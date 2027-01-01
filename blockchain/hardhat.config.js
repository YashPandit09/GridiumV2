require("@nomicfoundation/hardhat-chai-matchers")
const { subtask } = require("hardhat/config")
const { TASK_COMPILE_SOLIDITY_GET_SOLC_BUILD } = require("hardhat/builtin-tasks/task-names")
subtask(TASK_COMPILE_SOLIDITY_GET_SOLC_BUILD).setAction(async ({solcVersion}) => {
    if (!require("solc").version().startsWith(solcVersion+"+")) throw Error("Compiler lock mismatch")
    return {compilerPath:require.resolve("solc/soljson.js"),isSolcJs:true,version:solcVersion,longVersion:require("solc").version()}
})
module.exports = {solidity:{version:"0.8.26",settings:{optimizer:{enabled:true,runs:200},evmVersion:"cancun"}},
    networks:{localhost:{url:"http://127.0.0.1:8545",chainId:31337}}}
