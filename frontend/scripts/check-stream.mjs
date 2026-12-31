import { io } from 'socket.io-client'

const client = io(process.argv[2], { transports: ['websocket'], reconnection: false })
try {
  await new Promise((resolve, reject) => {
    let first
    const timer = setTimeout(() => reject(new Error('No advancing gateway ticks')), 10000)
    client.on('connect_error', reject)
    client.on('simulation_tick', tick => {
      if (!Number.isInteger(tick.step) || !Number.isFinite(tick.price)) {
        reject(new Error('Invalid tick'))
      } else if (first === undefined) {
        first = tick.step
      } else if (tick.step > first) {
        clearTimeout(timer)
        console.log('PASS advancing Socket.IO stream')
        resolve()
      }
    })
  })
} finally {
  client.disconnect()
}
