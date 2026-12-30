/** 클립보드는 한 번에 한 프로그램만 열 수 있다. 다른 프로그램이 쥐고 있으면 잠깐 뒤에 다시 해 본다. */
async function again(write: () => Promise<void>): Promise<void> {
  for (let left = 3; ; left--) {
    try {
      return await write();
    } catch (error) {
      if (left <= 1) throw error;
      await new Promise((done) => setTimeout(done, 150));
    }
  }
}

export const copyText = (text: string): Promise<void> => again(() => navigator.clipboard.writeText(text));
export const copyItem = (kinds: Record<string, Blob>): Promise<void> => again(() => navigator.clipboard.write([new ClipboardItem(kinds)]));
