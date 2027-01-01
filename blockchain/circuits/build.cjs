const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')
const {execFileSync} = require('node:child_process')
process.chdir(path.join(__dirname,'..'))
const dir = 'artifacts/proof'
fs.rmSync(dir,{recursive:true,force:true})
fs.mkdirSync(dir,{recursive:true})
function snark(...args) {
    execFileSync(process.execPath,['node_modules/snarkjs/build/cli.cjs',...args],{stdio:'inherit'})
}
const entropy = () => '-e='+crypto.randomBytes(48).toString('hex')
const circuit = 'circuits/energy_proof.circom'
fs.copyFileSync(circuit,dir+'/energy_proof.circom')
execFileSync(process.execPath,[path.resolve('node_modules/circom2/cli.js'),'energy_proof.circom','--r1cs','--wasm'],{cwd:dir,stdio:'inherit'})
snark('powersoftau','new','bn128','8',dir+'/initial.ptau')
snark('powersoftau','contribute',dir+'/initial.ptau',dir+'/contributed.ptau',entropy())
snark('powersoftau','prepare','phase2',dir+'/contributed.ptau',dir+'/ready.ptau')
snark('groth16','setup',dir+'/energy_proof.r1cs',dir+'/ready.ptau',dir+'/initial.zkey')
snark('zkey','contribute',dir+'/initial.zkey',dir+'/energy.zkey',entropy())
snark('zkey','verify',dir+'/energy_proof.r1cs',dir+'/ready.ptau',dir+'/energy.zkey')
snark('zkey','export','verificationkey',dir+'/energy.zkey',dir+'/key.json')
snark('zkey','export','solidityverifier',dir+'/energy.zkey',dir+'/Verifier.sol')
const verifier = fs.readFileSync(dir+'/Verifier.sol','utf8').replace('contract Groth16Verifier','contract EnergyProofVerifier')
if (!verifier.includes('contract EnergyProofVerifier') || JSON.parse(fs.readFileSync(dir+'/key.json')).nPublic!==2) throw Error('Unexpected verifier')
const target = '../frontend/public/proof'
fs.mkdirSync(target,{recursive:true})
const digest = file => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')
const hashes = {}
for (const [name,source] of Object.entries({'energy.wasm':dir+'/energy_proof_js/energy_proof.wasm',
    'energy.zkey':dir+'/energy.zkey','key.json':dir+'/key.json','snarkjs.min.js':'node_modules/snarkjs/build/snarkjs.min.js'})) {
    fs.copyFileSync(source,target+'/'+name)
    hashes[name]=digest(source)
}
const sol = 'contracts/EnergyProofVerifier.sol'
fs.writeFileSync(sol,verifier.replace('pragma solidity >=0.7.0 <0.9.0;', 'pragma solidity ^0.8.24;'))
const manifest = {version:1,setup:'local development only',circom:'2.2.2',snarkjs:'0.7.6',
    circuit:digest(circuit),verifier:digest(sol),hashes}
fs.writeFileSync(target+'/manifest.json',JSON.stringify(manifest,null,2))
