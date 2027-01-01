import {useState} from 'react'

type ChainState = {chainId:number, height:string, energyWh:string, stableMinor:string, feeBps:string,
    revision:string, test?:{compiler:string,swap:string,afterSwap:string,afterPenalty:string},
    roles:Record<string,string>, events:Record<string,{type:string,transactionHash:string,index:number,receipt?:object}>}
const base = import.meta.env.VITE_GATEWAY_URL || (import.meta.env.DEV?'http://127.0.0.1:8000':window.location.origin)
export function useGridiumAMM(token?:string) {
    const [state,setState] = useState<ChainState>()
    const [message,setMessage] = useState('')
    async function refresh() {
        try {
            const response = await fetch(base+'/chain/local',{headers:token?{Authorization:'Bearer '+token}:{}})
            if (!response.ok) throw Error()
            setState(await response.json())
            setMessage('')
        } catch {setState(undefined);setMessage('Local deployment unavailable or unreconciled')}
    }
    return {state,message,refresh}
}
