/** 열 수 있는 파일. Rust 쪽의 목록(main.rs, images.rs)과 같아야 하며, 시험이 견준다. */
export const FORMATS: { name: string; extensions: string[]; limits: string }[] = [
  {
    name: '한글',
    extensions: ['hwp', 'hwpx'],
    limits: '드물게 글이 겹치거나 빠질 수 있으며, 그런 페이지는 위쪽 줄에 알려 줍니다. Word로 바꾸면 메모, 차트, 글맵시처럼 옮기지 못한 것을 파일 옆에 적어 줍니다. 암호가 걸린 문서는 암호를 넣으면 열리고, 배포용 문서는 보기만 할 수 있습니다.',
  },
  { name: '한쇼', extensions: ['show'], limits: '일부만 열립니다. 열리지 않으면 한쇼에서 PPTX나 PDF로 저장해 열어 주세요.' },
  { name: 'PowerPoint', extensions: ['pptx'], limits: '[수정]을 누르면 글과 표, 그림, 도형을 고쳐 저장합니다. 애니메이션과 동영상은 움직이지 않습니다. 서명이나 매크로가 있거나 편집을 막아 둔 파일은 보기만 할 수 있습니다.' },
  { name: 'Excel', extensions: ['xlsx', 'xlsm'], limits: '[수정]을 누르면 값과 수식, 모양을 고쳐 저장하고 다시 계산합니다. 볼 때는 마지막으로 저장한 값을 그대로 보여 줍니다. 잠근 시트에서는 잠기지 않은 칸만 고칠 수 있습니다. 서명이나 매크로가 있거나 편집을 막아 둔 파일은 보기만 할 수 있습니다.' },
  { name: 'Word', extensions: ['docx'], limits: '[수정]을 누르면 글과 모양을 고치고, 수정내역을 기록하거나 적용해 저장합니다. 표와 그림은 있던 것을 두거나 지울 수만 있고 새로 넣지는 못합니다. 페이지 나눔이 Word와 조금 다를 수 있습니다. 서명이나 매크로가 있거나 편집을 막아 둔 문서는 보기만 할 수 있습니다.' },
  {
    name: 'PDF',
    extensions: ['pdf'],
    limits: '그림으로 스캔한 문서는 PDF 도구의 [글자 인식]으로 새 파일을 만들면 글을 찾고 복사할 수 있습니다. 편집을 막아 둔 문서는 다루지 않습니다.',
  },
  { name: '사진', extensions: ['jpg', 'jpeg', 'jfif', 'png', 'gif', 'webp', 'bmp', 'svg', 'avif', 'tif', 'tiff'], limits: 'TIFF는 여러 장이 든 파일도 모두 보여 줍니다.' },
];

export const UNSUPPORTED = '예전 형식인 DOC, PPT, XLS와 아이폰의 HEIC 사진은 아직 열 수 없습니다. 원래 프로그램에서 DOCX, PPTX, XLSX, JPG로 저장해 주세요. 보안 프로그램으로 잠긴 회사 문서도 열지 않습니다.';
