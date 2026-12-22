/** 문서 내용의 고유값. 이름이나 위치가 바뀌어도 같은 문서인지 알아본다. */
export async function fingerprint(data: ArrayBuffer): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', data));
  return [...digest].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}
