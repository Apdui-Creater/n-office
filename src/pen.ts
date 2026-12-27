/** 글이 없는 곳에 긋는 형광펜의 굵기. A4 에서 14pt 이고, 크게 스캔한 페이지에서는 그만큼 굵다. */
export const penWidth = (width: number, height: number): number => (Math.min(width, height) * 14) / 595;

/** 형광펜 모양의 마우스 커서. 촉의 끝이 가리키는 자리다. */
export function penCursor(color: string): string {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 32 32"><g stroke="#1c2b29" stroke-width="1.5" stroke-linejoin="round"><path d="M12 13 22 3l7 7-10 10z" fill="#fff"/><path d="m12 13 7 7-4 3H9v-6z" fill="${color}"/><path d="M9 19v4h4l-3 4H3z" fill="${color}"/></g></svg>`;
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}") 4 26, crosshair`;
}
