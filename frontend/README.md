# Gridium dashboard

React 19, TypeScript, Vite, Three.js and Zustand. It shows the simulated 15-household grid, the AMM floor,
household views, replay, experiment comparison and, in the protected lab, role workspaces.

```sh
npm ci --prefix frontend
npm run dev --prefix frontend      # needs the engine and gateway; `python app.py` starts all three
npm run lint --prefix frontend
npm run build --prefix frontend
```

Set `VITE_SOCKET_URL` or `VITE_GATEWAY_URL` if the gateway is not on its default port. Browser checks are in
`scripts/` and are described in the [main README](../README.md#running-checks).
