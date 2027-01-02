// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.24;

import "@openzeppelin/contracts/access/AccessControl.sol";
import "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import "./EnergyToken.sol";
import "./IEnergyProofVerifier.sol";
import "./EnergyProofVerifier.sol";

/**
 * @title  AegisAMM
 * @notice Constant-Product Automated Market Maker for decentralised energy trading.
 *
 * ┌─────────────────────────────────────────────────────────────────┐
 * │  Bonding Curve: x · y = k                                       │
 * │  x = energyReserve (kWh tokens, ID 1–24 in EnergyToken)        │
 * │  y = stableReserve (stablecoin,  ID 0  in EnergyToken)         │
 * │  k = invariant (must hold after every swap, net of fees)        │
 * └─────────────────────────────────────────────────────────────────┘
 *
 * Key Functions:
 *   addLiquidity()             → Seed the pool with energy + stable (no proof)
 *   addLiquidityWithProof()   → Consume a surplus allocation on a proof-enabled pool
 *   swapStableForEnergy()  → Primary trade: pay USDC, receive kWh
 *   swapEnergyForStable()  → Reverse trade: sell kWh, receive USDC
 *   updateSwapFee()        → Called by Python DDPG agent (RL_OPERATOR_ROLE)
 *   slashBadActor()        → Seize collateral after oracle flags delivery failure
 *
 * Security:
 *   ReentrancyGuard  — prevents re-entrancy on all state-mutating calls
 *   AccessControl    — RL_OPERATOR_ROLE for fee updates; ORACLE_ROLE for slashing
 *   Overflow-safe    — Solidity 0.8.x built-in arithmetic checks
 */
contract AegisAMM is AccessControl, ReentrancyGuard {

    // ── Roles ────────────────────────────────────────────────────────
    bytes32 public constant RL_OPERATOR_ROLE  = keccak256("RL_OPERATOR_ROLE");
    bytes32 public constant ORACLE_ROLE       = keccak256("ORACLE_ROLE");

    // ── Constants ─────────────────────────────────────────────────────
    uint256 public constant ENERGY_TOKEN_ID   = 1;   // use slot 1 (01:00–02:00 energy)
    uint256 public constant STABLE_TOKEN_ID   = 0;   // stablecoin
    uint256 public constant FEE_DENOMINATOR   = 10_000; // basis points (100% = 10 000)
    uint256 public constant MIN_SWAP_FEE_BPS  = 10;    // 0.10 %
    uint256 public constant MAX_SWAP_FEE_BPS  = 500;   // 5.00 %
    uint256 public constant SLASH_PCT_BPS     = 5_000; // 50 % collateral seized on slash

    // ── State ─────────────────────────────────────────────────────────
    EnergyToken public immutable token;
    address public immutable zkVerifier; // Phase 4: address(0) = proof path disabled

    uint256 public energyReserve;   // x  (Wh)
    uint256 public stableReserve;   // y  (stablecoin units)
    uint256 public k;               // invariant:  x · y = k
    uint256 public swapFeeBPS;      // DDPG-controlled fee in basis points (default 134 = 1.34 %)
    uint256 public totalLPShares;   // total LP shares outstanding

    mapping(address => uint256) public lpShares;          // LP provider → share amount
    mapping(address => uint256) public energyCommitments; // node → kWh committed to delivery

    // ── Events ────────────────────────────────────────────────────────
    event LiquidityAdded(
        address indexed provider,
        uint256 energyIn,
        uint256 stableIn,
        uint256 lpSharesMinted
    );
    event LiquidityRemoved(
        address indexed provider,
        uint256 energyOut,
        uint256 stableOut,
        uint256 lpSharesBurned
    );
    event SwapStableForEnergy(
        address indexed trader,
        uint256 stableIn,
        uint256 energyOut,
        uint256 feePaid,
        uint256 newPrice
    );
    event SwapEnergyForStable(
        address indexed trader,
        uint256 energyIn,
        uint256 stableOut,
        uint256 feePaid,
        uint256 newPrice
    );
    event SwapFeeUpdated(uint256 oldFeeBPS, uint256 newFeeBPS, address indexed operator);
    event BadActorSlashed(
        address indexed node,
        uint256 collateralSeized,
        uint256 redistributedToPool
    );
    event EnergyCommitted(address indexed node, uint256 amountWh);

    // ── Constructor ───────────────────────────────────────────────────
    /**
     * @param tokenAddress   Deployed EnergyToken contract address
     * @param initialFeeBPS  Starting swap fee from Python config (e.g. 134 = 1.34%)
     * @param verifierAddress Phase 4 zk-SNARK verifier; pass address(0) to disable addLiquidityWithProof
     */
    constructor(address tokenAddress, uint256 initialFeeBPS, address verifierAddress) {
        require(tokenAddress != address(0), "AegisAMM: zero token address");
        require(
            initialFeeBPS >= MIN_SWAP_FEE_BPS && initialFeeBPS <= MAX_SWAP_FEE_BPS,
            "AegisAMM: fee out of range"
        );
        token = EnergyToken(tokenAddress);
        swapFeeBPS = initialFeeBPS;
        require(verifierAddress == address(0) || verifierAddress.codehash == keccak256(type(EnergyProofVerifier).runtimeCode), "Unexpected verifier");
        zkVerifier = verifierAddress;

        _grantRole(DEFAULT_ADMIN_ROLE, msg.sender);
    }

    // ════════════════════════════════════════════════════════════════
    //  LIQUIDITY
    // ════════════════════════════════════════════════════════════════

    enum State { Normal, Restricted, Paused, Recovering }
    State public marketState;
    address public restrictedAccount;
    uint256 public referenceBlock;
    uint256 public referencePrice;
    uint256 public windowWh;
    bool public paused;
    event PauseChanged(bool paused);
    event MarketDecision(State state, address account, address actor, string reason, uint256 price, uint256 volumeWh);
    event LiquidityReview(address provider, uint256 previousShares, uint256 currentShares);
    event CustodyRestored(address indexed actor, uint256 energyIn, uint256 stableIn);

    /// @notice Restore an audited custody shortfall while paused without minting shares or lowering reserves.
    function restoreCustody(uint256 energyIn, uint256 stableIn)
        external onlyRole(DEFAULT_ADMIN_ROLE) nonReentrant
    {
        require(marketState == State.Paused, "Pool must be paused");
        uint256 actualEnergy = token.balanceOf(address(this), ENERGY_TOKEN_ID);
        uint256 actualStable = token.balanceOf(address(this), STABLE_TOKEN_ID);
        require(actualEnergy < energyReserve || actualStable < stableReserve, "No shortfall");
        require(energyIn == energyReserve - actualEnergy && stableIn == stableReserve - actualStable, "Exact shortfall required");
        uint256[] memory ids = new uint256[](2);
        uint256[] memory amounts = new uint256[](2);
        ids[0] = ENERGY_TOKEN_ID; amounts[0] = energyIn;
        ids[1] = STABLE_TOKEN_ID; amounts[1] = stableIn;
        token.safeBatchTransferFrom(msg.sender, address(this), ids, amounts, "");
        emit CustodyRestored(msg.sender, energyIn, stableIn);
    }

    function _transition(State next, address account, string memory reason) private {
        require(next != marketState && bytes(reason).length >= 3 && bytes(reason).length <= 200, "Invalid decision");
        marketState = next;
        restrictedAccount = account;
        bool hold = next == State.Paused || (next == State.Recovering && account == address(0));
        if (paused != hold) emit PauseChanged(hold);
        paused = hold;
        emit MarketDecision(next, account, msg.sender, reason, referencePrice, windowWh);
        if (next == State.Normal) referenceBlock = 0;
    }

    function control(State next, address account, uint256 observedBlock, string calldata reason)
        external onlyRole(DEFAULT_ADMIN_ROLE)
    {
        if (next == State.Paused) {
            _transition(next, address(0), reason);
        } else if (next == State.Restricted) {
            require(marketState == State.Normal && account != address(0), "Invalid restriction");
            _transition(next, account, reason);
        } else {
            require(observedBlock < block.number && block.number - observedBlock <= 3, "Stale review");
            require(token.balanceOf(address(this), 0) == stableReserve && token.balanceOf(address(this), 1) == energyReserve, "Custody mismatch");
            if (next == State.Recovering) {
                require(marketState == State.Paused || marketState == State.Restricted, "No hold");
                _transition(next, restrictedAccount, reason);
            } else {
                require(marketState == State.Recovering, "Review required");
                _transition(next, address(0), reason);
            }
        }
    }

    function _startWindow() private {
        if (referenceBlock != block.number) {
            referenceBlock = block.number;
            referencePrice = stableReserve * 1e18 / energyReserve;
            windowWh = 0;
        }
    }

    function _observe(uint256 amountWh, uint256 price) private {
        windowWh += amountWh;
        if (windowWh >= 1000 && referencePrice > 0 && price * 100 <= referencePrice * 90)
            _transition(State.Paused, address(0), "Reserve decline >= 10%");
    }
    modifier trading() {
        require(!paused, "Pool paused");
        require(msg.sender != restrictedAccount, "Account restricted");
        require(token.balanceOf(address(this), 0) == stableReserve && token.balanceOf(address(this), 1) == energyReserve, "Custody mismatch");
        _;
    }

    /**
     * @notice Seed the AMM pool with initial liquidity.
     * @dev    LP shares are minted proportionally. On first deposit, shares = sqrt(energyIn * stableIn).
     *         Subsequent deposits must maintain the current ratio.
     * @param energyIn Amount of energy tokens (ID 1) to deposit
     * @param stableIn Amount of stablecoin (ID 0) to deposit
     */
    function addLiquidity(uint256 energyIn, uint256 stableIn)
        external trading
        nonReentrant
        returns (uint256 shares)
    {
        return _deposit(energyIn, stableIn);
    }

    function _deposit(uint256 energyIn, uint256 stableIn) private returns (uint256 shares) {
        require(energyIn > 0 && stableIn > 0, "AegisAMM: zero liquidity");

        // Transfer both token types in one gas-efficient batch call
        uint256[] memory ids     = new uint256[](2);
        uint256[] memory amounts = new uint256[](2);
        ids[0] = ENERGY_TOKEN_ID; amounts[0] = energyIn;
        ids[1] = STABLE_TOKEN_ID; amounts[1] = stableIn;
        token.safeBatchTransferFrom(msg.sender, address(this), ids, amounts, "");

        if (totalLPShares == 0) {
            // Geometric mean for first deposit (avoids ratio manipulation)
            shares = _sqrt(energyIn * stableIn);
        } else {
            // Proportional to current pool ratio (use min to prevent dilution)
            uint256 sharesByEnergy = (energyIn * totalLPShares) / energyReserve;
            uint256 sharesByStable = (stableIn * totalLPShares) / stableReserve;
            shares = sharesByEnergy < sharesByStable ? sharesByEnergy : sharesByStable;
        }

        require(shares > 0, "AegisAMM: zero LP shares");

        energyReserve += energyIn;
        stableReserve += stableIn;
        k = energyReserve * stableReserve;

        totalLPShares         += shares;
        lpShares[msg.sender]  += shares;

        if (totalLPShares > shares && shares * 10 >= totalLPShares - shares)
            emit LiquidityReview(msg.sender, totalLPShares - shares, totalLPShares);
        emit LiquidityAdded(msg.sender, energyIn, stableIn, shares);
    }

    struct Allocation {
        address owner;
        uint64 expires;
        uint16 amountWh;
        bool used;
    }
    mapping(uint64 => Allocation) public allocations;
    mapping(bytes32 => uint64) public intervalAllocations;
    event SurplusAuthorized(uint64 indexed record, address indexed owner, bytes32 indexed intervalKey, uint16 amountWh, uint64 expires);
    event SurplusDeposited(uint64 indexed record, address indexed owner, uint256 amountWh, uint256 shares);

    /// One opaque record per accepted meter interval. The oracle checks outstanding sales.
    function authorizeSurplus(uint64 record, address owner, uint16 amountWh, uint64 expires, bytes32 intervalKey)
        external onlyRole(ORACLE_ROLE) trading
    {
        require(record != 0 && allocations[record].owner == address(0), "Record already assigned");
        require(intervalKey != bytes32(0) && intervalAllocations[intervalKey] == 0, "Interval already allocated");
        require(owner != address(0) && amountWh > 0 && expires > block.timestamp, "Invalid allocation");
        allocations[record] = Allocation(owner, expires, amountWh, false);
        intervalAllocations[intervalKey] = record;
        emit SurplusAuthorized(record, owner, intervalKey, amountWh, expires);
    }

    function addLiquidityWithProof(
        uint64 record, uint256 amountWh, uint256 stableIn,
        uint256[2] calldata a, uint256[2][2] calldata b, uint256[2] calldata c
    ) external trading nonReentrant returns (uint256 shares) {
        require(zkVerifier != address(0), "Verifier disabled");
        Allocation storage allocation = allocations[record];
        require(allocation.owner == msg.sender && !allocation.used, "Unavailable allocation");
        require(block.timestamp < allocation.expires && allocation.amountWh == amountWh, "Ineligible amount or expiry");
        require(IEnergyProofVerifier(zkVerifier).verifyProof(a, b, c, [amountWh, uint256(record)]), "Invalid surplus proof");
        allocation.used = true;
        shares = _deposit(amountWh, stableIn);
        emit SurplusDeposited(record, msg.sender, amountWh, shares);
    }

    /**
     * @notice Withdraw liquidity proportional to LP share.
     * @param shares Number of LP shares to redeem
     */
    function removeLiquidity(uint256 shares)
        external trading
        nonReentrant
        returns (uint256 energyOut, uint256 stableOut)
    {
        require(shares > 0, "AegisAMM: zero shares");
        require(lpShares[msg.sender] >= shares, "AegisAMM: insufficient LP shares");

        energyOut = (shares * energyReserve) / totalLPShares;
        stableOut = (shares * stableReserve) / totalLPShares;

        lpShares[msg.sender] -= shares;
        totalLPShares        -= shares;
        energyReserve        -= energyOut;
        stableReserve        -= stableOut;
        k = energyReserve * stableReserve;

        // Return both token types in one batch transfer
        uint256[] memory ids     = new uint256[](2);
        uint256[] memory amounts = new uint256[](2);
        ids[0] = ENERGY_TOKEN_ID; amounts[0] = energyOut;
        ids[1] = STABLE_TOKEN_ID; amounts[1] = stableOut;
        token.safeBatchTransferFrom(address(this), msg.sender, ids, amounts, "");

        if (shares * 10 >= totalLPShares + shares)
            emit LiquidityReview(msg.sender, totalLPShares + shares, totalLPShares);
        emit LiquidityRemoved(msg.sender, energyOut, stableOut, shares);
    }

    // ════════════════════════════════════════════════════════════════
    //  SWAPS  (x · y = k  bonding curve)
    // ════════════════════════════════════════════════════════════════

    /**
     * @notice Primary trade: pay stablecoin (USDC), receive energy tokens (kWh).
     *
     * Math (constant-product):
     *   y' = y + Δy_in_after_fee
     *   x' = k / y'
     *   Δx_out = x - x'
     *
     * Where:
     *   Δy_in_after_fee = Δy_in × (FEE_DENOMINATOR - swapFeeBPS) / FEE_DENOMINATOR
     *
     * @param stableIn       Stablecoin amount the trader pays
     * @param minEnergyOut   Slippage guard — revert if energy received < this
     */
    function swapStableForEnergy(uint256 stableIn, uint256 minEnergyOut)
        external trading
        nonReentrant
        returns (uint256 energyOut)
    {
        require(stableIn > 0, "AegisAMM: zero stable input");
        require(energyReserve > 0 && stableReserve > 0, "AegisAMM: pool empty");

        // ── Deduct swap fee ──────────────────────────────────────────
        uint256 feeAmount      = (stableIn * swapFeeBPS) / FEE_DENOMINATOR;
        uint256 stableInNetFee = stableIn - feeAmount;

        // ── x · y = k  →  Δx = x - k / (y + Δy_net) ────────────────
        uint256 newStableReserve  = stableReserve + stableInNetFee;
        uint256 newEnergyReserve  = energyReserve - energyReserve * stableInNetFee / newStableReserve;          // integer division (rounds down → user-safe)
        energyOut                 = energyReserve - newEnergyReserve;

        require(energyOut > 0,           "AegisAMM: zero output");
        require(energyOut >= minEnergyOut, "AegisAMM: slippage exceeded");

        // ── Fee stays in the pool → increases k slightly ─────────────
        _startWindow();
        stableReserve = newStableReserve + feeAmount; // fee accrues to LPs
        energyReserve = newEnergyReserve;
        k             = energyReserve * stableReserve;

        // ── Token transfers ───────────────────────────────────────────
        //    Trader pays stableIn  (stablecoin, ID 0)
        token.safeTransferFrom(msg.sender, address(this), STABLE_TOKEN_ID, stableIn, "");
        //    Trader receives energyOut  (energy token, ID 1)
        token.safeTransferFrom(address(this), msg.sender, ENERGY_TOKEN_ID, energyOut, "");

        uint256 _spotPrice = (stableReserve * 1e18) / energyReserve; // scaled price

        emit SwapStableForEnergy(msg.sender, stableIn, energyOut, feeAmount, _spotPrice);
        _observe(energyOut, _spotPrice);
    }

    /**
     * @notice Reverse trade: sell energy tokens (kWh), receive stablecoin (USDC).
     *
     * Math:
     *   x' = x + Δx_in_after_fee
     *   y' = k / x'
     *   Δy_out = y - y'
     *
     * @param energyIn      Energy token amount the seller provides
     * @param minStableOut  Slippage guard
     */
    function swapEnergyForStable(uint256 energyIn, uint256 minStableOut)
        external trading
        nonReentrant
        returns (uint256 stableOut)
    {
        require(energyIn > 0, "AegisAMM: zero energy input");
        require(energyReserve > 0 && stableReserve > 0, "AegisAMM: pool empty");

        uint256 feeAmount      = (energyIn * swapFeeBPS) / FEE_DENOMINATOR;
        uint256 energyInNetFee = energyIn - feeAmount;

        uint256 newEnergyReserve = energyReserve + energyInNetFee;
        uint256 newStableReserve = stableReserve - stableReserve * energyInNetFee / newEnergyReserve;
        stableOut                = stableReserve - newStableReserve;

        require(stableOut > 0,           "AegisAMM: zero output");
        require(stableOut >= minStableOut, "AegisAMM: slippage exceeded");

        _startWindow();
        energyReserve = newEnergyReserve + feeAmount; // fee to LPs
        stableReserve = newStableReserve;
        k             = energyReserve * stableReserve;

        token.safeTransferFrom(msg.sender, address(this), ENERGY_TOKEN_ID, energyIn, "");
        token.safeTransferFrom(address(this), msg.sender, STABLE_TOKEN_ID, stableOut, "");

        uint256 _spotPrice = (stableReserve * 1e18) / energyReserve;
        emit SwapEnergyForStable(msg.sender, energyIn, stableOut, feeAmount, _spotPrice);
        _observe(energyIn, _spotPrice);
    }

    // ════════════════════════════════════════════════════════════════
    //  RL FEE CONTROLLER  (DDPG agent hook)
    // ════════════════════════════════════════════════════════════════

    /**
     * @notice Python DDPG agent calls this to update the dynamic swap fee.
     * @dev    Only RL_OPERATOR_ROLE can call (the Node.js gateway wallet).
     *         Fee bounded to [0.10%, 5.00%] to prevent runaway pricing.
     * @param newFeeBPS New fee in basis points (e.g. 134 = 1.34%)
     */
    function updateSwapFee(uint256 newFeeBPS) external trading onlyRole(RL_OPERATOR_ROLE) {
        require(
            newFeeBPS >= MIN_SWAP_FEE_BPS && newFeeBPS <= MAX_SWAP_FEE_BPS,
            "AegisAMM: fee out of range"
        );
        uint256 old = swapFeeBPS;
        swapFeeBPS = newFeeBPS;
        emit SwapFeeUpdated(old, newFeeBPS, msg.sender);
    }

    // ════════════════════════════════════════════════════════════════
    //  ENERGY COMMITMENT  (pre-trade collateral)
    // ════════════════════════════════════════════════════════════════

    /**
     * @notice Prosumer commits to delivering `amountWh` of energy.
     *         Must lock collateral in EnergyToken before calling.
     * @param amountWh Wh units the prosumer guarantees to inject
     */
    function commitEnergyDelivery(uint256 amountWh) external trading {
        require(!token.deliveryFailed(msg.sender), "Failure pending");
        require(amountWh > 0, "AegisAMM: zero commitment");
        require(
            token.collateralLocked(msg.sender) > 0,
            "AegisAMM: lock collateral first"
        );
        energyCommitments[msg.sender] += amountWh;
        emit EnergyCommitted(msg.sender, amountWh);
    }

    // ════════════════════════════════════════════════════════════════
    //  SLASH BAD ACTOR  (adversarial enforcement layer)
    // ════════════════════════════════════════════════════════════════

    function completeDelivery(address node) external onlyRole(ORACLE_ROLE) nonReentrant {
        delete energyCommitments[node];
        token.releaseCollateral(node);
    }

    /// @notice Resolve one failed commitment and book actual stable units received.
    function slashBadActor(address node) external onlyRole(ORACLE_ROLE) trading nonReentrant {
        require(totalLPShares > 0 && energyCommitments[node] > 0, "No eligible commitment");
        delete energyCommitments[node];
        uint256 penalty = token.resolveFailure(node);
        stableReserve += penalty;
        k = energyReserve * stableReserve;
        emit BadActorSlashed(node, penalty, penalty);
    }

    // ════════════════════════════════════════════════════════════════
    //  VIEW FUNCTIONS
    // ════════════════════════════════════════════════════════════════

    /// @notice Current spot price:  y / x  (stable per energy unit, 18-decimal scaled)
    function spotPrice() external view returns (uint256) {
        if (energyReserve == 0) return 0;
        return (stableReserve * 1e18) / energyReserve;
    }

    /// @notice Preview how much energy a given stable input buys (no state change)
    function quoteStableForEnergy(uint256 stableIn)
        external view
        returns (uint256 energyOut, uint256 feeAmount)
    {
        require(energyReserve > 0 && stableReserve > 0, "AegisAMM: pool empty");
        feeAmount          = (stableIn * swapFeeBPS) / FEE_DENOMINATOR;
        uint256 stableNet  = stableIn - feeAmount;
        uint256 newStable  = stableReserve + stableNet;
        uint256 newEnergy  = energyReserve - energyReserve * stableNet / newStable;
        energyOut          = energyReserve - newEnergy;
    }

    /// @notice Preview how much stable a given energy input yields (no state change)
    function quoteEnergyForStable(uint256 energyIn)
        external view
        returns (uint256 stableOut, uint256 feeAmount)
    {
        require(energyReserve > 0 && stableReserve > 0, "AegisAMM: pool empty");
        feeAmount          = (energyIn * swapFeeBPS) / FEE_DENOMINATOR;
        uint256 energyNet  = energyIn - feeAmount;
        uint256 newEnergy  = energyReserve + energyNet;
        uint256 newStable  = stableReserve - stableReserve * energyNet / newEnergy;
        stableOut          = stableReserve - newStable;
    }

    /// @notice Current swap fee as a human-readable percentage string basis
    function swapFeePercent() external view returns (uint256 numerator, uint256 denominator) {
        return (swapFeeBPS, FEE_DENOMINATOR);
    }

    /// @notice Full pool state snapshot (mirrors SDD /market-state endpoint)
    function poolState()
        external view
        returns (
            uint256 _energyReserve,
            uint256 _stableReserve,
            uint256 _k,
            uint256 _swapFeeBPS,
            uint256 _spotPrice,
            uint256 _totalLPShares
        )
    {
        return (
            energyReserve,
            stableReserve,
            k,
            swapFeeBPS,
            energyReserve > 0 ? (stableReserve * 1e18) / energyReserve : 0,
            totalLPShares
        );
    }

    // ════════════════════════════════════════════════════════════════
    //  INTERNAL HELPERS
    // ════════════════════════════════════════════════════════════════

    /// @dev Babylonian square root (for initial LP share calculation)
    function _sqrt(uint256 y) internal pure returns (uint256 z) {
        if (y > 3) {
            z = y;
            uint256 x = y / 2 + 1;
            while (x < z) {
                z = x;
                x = (y / x + x) / 2;
            }
        } else if (y != 0) {
            z = 1;
        }
    }

    // ── ERC-1155 Receiver Hook ────────────────────────────────────────
    function supportsInterface(bytes4 id) public view override returns (bool) {
        return id == 0x4e2312e0 || super.supportsInterface(id);
    }

    function onERC1155Received(address operator, address, uint256, uint256, bytes calldata)
        external view returns (bytes4)
    {
        require(msg.sender == address(token) && (operator == address(this) || operator == address(token)), "Unbooked deposit");
        return this.onERC1155Received.selector;
    }

    function onERC1155BatchReceived(address operator, address, uint256[] calldata,
        uint256[] calldata, bytes calldata)
        external view returns (bytes4)
    {
        require(msg.sender == address(token) && (operator == address(this) || operator == address(token)), "Unbooked deposit");
        return this.onERC1155BatchReceived.selector;
    }
}
