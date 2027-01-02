export type Reading = {nodeId:number, generationKW:number, loadKW:number, socPct:number}
export type Sale = {step:number, deliveryId:string, wh:number, fee:number, credit:number}
export const chapters: number[]
export function project(seconds:number): {
    run:string, chapter:number, step:number, interval:number, fee:number, nodes:Reading[],
    held:boolean, fill:Sale|null, flow:boolean, blocked:string|null, decision:string
}
