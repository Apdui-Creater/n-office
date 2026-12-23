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

export default defineConfig({
  plugins: [pdfAssets],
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
