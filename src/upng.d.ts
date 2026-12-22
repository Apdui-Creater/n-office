declare module 'upng-js' {
  const UPNG: {
    /** colors 가 0이면 원래 색 그대로, 아니면 그 수만큼만 남긴다. */
    encode(frames: ArrayBuffer[], width: number, height: number, colors: number): ArrayBuffer;
  };
  export default UPNG;
}
