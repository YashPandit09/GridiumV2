// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.24;

contract EvidenceRegistry {
    address public immutable custodian;
    mapping(bytes32 => uint256) public anchoredAt;
    event Anchored(bytes32 indexed digest, address indexed actor, uint256 timestamp);

    constructor() {
        custodian = msg.sender;
    }

    function anchor(bytes32 digest) external {
        require(msg.sender == custodian, "Custodian required");
        require(digest != bytes32(0) && anchoredAt[digest] == 0, "Invalid or duplicate digest");
        anchoredAt[digest] = block.timestamp;
        emit Anchored(digest, msg.sender, block.timestamp);
    }
}
