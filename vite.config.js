import { defineConfig } from 'vite';

export default defineConfig({
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:5000',
        changeOrigin: true,
        configure(proxy) {
          proxy.on('proxyReq', proxyRequest => {
            proxyRequest.removeHeader('origin');
          });
        }
      }
    }
  },
  build: {
    rollupOptions: {
      input: [
        'index.html',
        'login.html',
        'register.html',
        'forgot-password.html',
        'dashboard.html',
        'profile.html',
        'settings.html'
      ]
    }
  }
});
