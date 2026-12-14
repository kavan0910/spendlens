import react from '@vitejs/plugin-react'
import { defineConfig, type Plugin } from 'vite'
import { loadEnv } from './server/env.ts'
import { buildBankApi, buildCouch, buildLock, buildMarkets, buildTrading } from './server/index.ts'

/** Serves /api/bank/* from the same origin as the app, so one `npm run dev` runs everything. */
function bankApi(): Plugin {
  // the market scanner (background emails) runs only in `npm run start`, so dev servers never send duplicate alerts
  const mount = (server: { middlewares: { use: (fn: any) => unknown } }) => { const env = loadEnv(); server.middlewares.use(buildBankApi(env)); server.middlewares.use(buildMarkets(env).handler); server.middlewares.use(buildTrading(env).handler); server.middlewares.use(buildCouch(env).handler); server.middlewares.use(buildLock().handler) } // must return void: Vite treats a returned function as a post-hook
  return { name: 'spendlens-bank-api', configureServer: mount, configurePreviewServer: mount }
}

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), bankApi()],
  // reached privately through Tailscale Serve (https://<machine>.<tailnet>.ts.net); the servers still listen on this Mac only
  server: { allowedHosts: ['.ts.net'] },
  preview: { allowedHosts: ['.ts.net'] },
})
