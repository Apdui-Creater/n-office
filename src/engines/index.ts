import { detectFormat } from '../detect.ts';
import { DocumentError, damaged } from '../errors.ts';
import type { Engine, OpenOptions } from './types.ts';

/** 형식에 맞는 엔진만 그때 불러온다. */
export async function openDocument(data: ArrayBuffer, options: OpenOptions): Promise<Engine> {
  const format = detectFormat(new Uint8Array(data));
  try {
    switch (format) {
      case 'hwp':
      case 'hwpx':
        return await (await import('./hwp.ts')).openHwp(data, options);
      case 'pptx':
        return await (await import('./pptx.ts')).openPptx(data);
      case 'pdf':
        return await (await import('./pdf.ts')).openPdf(data, options);
      case 'xlsx':
        return await (await import('./xlsx.ts')).openXlsx(data);
      case 'docx':
        return await (await import('./docx.ts')).openDocx(data, options.changes);
    }
  } catch (error) {
    if (error instanceof DocumentError || options.signal.aborted) throw error;
    console.error(error);
    throw damaged();
  }
}
