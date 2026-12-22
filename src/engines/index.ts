import { detectFormat } from '../detect.ts';
import { DocumentError, damaged } from '../errors.ts';
import type { Engine } from './types.ts';

/** 형식에 맞는 엔진만 그때 불러온다. */
export async function openDocument(data: ArrayBuffer): Promise<Engine> {
  const format = detectFormat(new Uint8Array(data));
  try {
    switch (format) {
      case 'hwp':
      case 'hwpx':
        return await (await import('./hwp.ts')).openHwp(data);
      case 'pptx':
        return await (await import('./pptx.ts')).openPptx(data);
      case 'pdf':
        return await (await import('./pdf.ts')).openPdf(data);
      case 'docx':
        return await (await import('./docx.ts')).openDocx(data);
    }
  } catch (error) {
    if (error instanceof DocumentError) throw error;
    console.error(error);
    throw damaged();
  }
}
