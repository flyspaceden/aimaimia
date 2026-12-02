import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import path from 'path'

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, 'src'),
    },
  },
  server: {
    port: 5174, // 与管理后台 5173 区分
    proxy: {
      '/api': {
        // 本地验收可设 VITE_DEV_API_PROXY=https://test-api.ai-maimai.com 指向测试环境（只影响 vite dev，不进构建产物）
        target: process.env.VITE_DEV_API_PROXY || 'http://localhost:3000',
        changeOrigin: true,
      },
    },
  },
  build: {
    rollupOptions: {
      output: {
        manualChunks: {
          'vendor-react': ['react', 'react-dom', 'react-router-dom'],
          'vendor-antd': ['antd', '@ant-design/icons'],
          'vendor-pro': ['@ant-design/pro-components'],
          'vendor-charts': ['@ant-design/charts'],
          'vendor-query': ['@tanstack/react-query'],
        },
      },
    },
  },
})
