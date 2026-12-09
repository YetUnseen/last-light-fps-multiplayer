import {defineConfig} from 'vite';
import react from '@vitejs/plugin-react';
export default defineConfig({plugins:[react()],server:{proxy:{'/ws':{target:'ws://localhost:3000',ws:true}}},build:{outDir:'dist/public',emptyOutDir:true,assetsDir:'assets',target:'es2022'}});
