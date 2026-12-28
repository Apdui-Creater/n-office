import { cpSync } from 'node:fs';
import { defineConfig } from 'vite';

// PDF.js 가 실행 중에 찾는 글자표·기본 글꼴·디코더. 인터넷 없이 쓰도록 프로그램에 함께 넣는다.
const pdfAssets = {
  name: 'pdf-assets',
  buildStart() {
    for (const dir of ['cmaps', 'standard_fonts', 'wasm']) {
      cpSync(`node_modules/pdfjs-dist/${dir}`, `public/pdfjs/${dir}`, { recursive: true });
    }
  },
};

// 편집 부품의 공유·AI 기능은 쓰지 않는다. 다른 PC 와 잇는 코드가 프로그램에 섞이면 빌드를 멈춘다.
const offline = {
  name: 'offline',
  generateBundle(_options: unknown, files: Record<string, { type: string; code?: string }>) {
    for (const [name, { code }] of Object.entries(files)) {
      const found = code?.match(/RTCPeerConnection|\bstun:|y-webrtc|y-websocket|simple-peer|@ai-sdk\//);
      if (found) throw new Error(`${name} 에 쓰지 않기로 한 ${found[0]} 이 들어 있음`);
    }
  },
};

export default defineConfig({
  plugins: [pdfAssets, offline],
  clearScreen: false,
  server: {
    port: 5173,
    strictPort: true,
    // 자동 시험용 문서 폴더. 빌드에 섞이지 않게 저장소 밖에 두고 개발 서버로만 읽는다.
    fs: { allow: ['.', process.env.N_OFFICE_CORPUS ?? '.'] },
  },
  worker: { format: 'es' },
  build: { target: 'chrome111', chunkSizeWarningLimit: 4000, rolldownOptions: { input: ['index.html', 'audience.html', 'panel.html', 'tabs.html'] } },
});
