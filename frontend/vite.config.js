import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// The API runs on :3000 in development; the browser talks to Vite only.
export default defineConfig({
  plugins: [react()],
  server: {
    proxy: {
      '/api': 'http://localhost:3000',
      '/health': 'http://localhost:3000',
    },
  },
  preview: {
    proxy: {
      '/api': 'http://localhost:3000',
      '/health': 'http://localhost:3000',
    },
  },
})
