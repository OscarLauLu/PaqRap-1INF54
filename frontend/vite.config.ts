import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

// https://vite.dev/config/
export default defineConfig({
  plugins: [tailwindcss(), react()],
  // Solo para desarrollo, accesible únicamente desde esta máquina. En el despliegue se sirve
  // el frontend compilado con nginx (ver Dockerfile y nginx.conf).
  server: {
    port: 5173,
    proxy: {
      // Backend de SIMULACIÓN (5D y colapso)
      '/sim/api': {
        target: process.env.API_SIM_URL || 'http://localhost:8081',
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/sim/, ''),
      },
      // Backend de OPERACIÓN (operación día a día y registro)
      '/api': {
        target: process.env.API_URL || 'http://localhost:8080',
        changeOrigin: true,
      },
    },
  },
})
