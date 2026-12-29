# 다른 사람이 만든 구성 요소

## 이 저장소에 들어 있는 것

| 이름 | 사용 조건 | 전문 | 만든 곳 |
| --- | --- | --- | --- |
| 나눔고딕, 나눔명조 | OFL-1.1 | [src/fonts/nanum/LICENSE](src/fonts/nanum/LICENSE) | http://hangeul.naver.com/ |
| Carlito | OFL-1.1 | [src/fonts/carlito/LICENSE](src/fonts/carlito/LICENSE) | https://github.com/googlefonts/carlito |
| PP-OCRv5 (글자 찾기, 한국어 글자 인식) | Apache-2.0 | [public/ocr/LICENSE](public/ocr/LICENSE) | https://github.com/PaddlePaddle/PaddleOCR |
| BiRefNet lite (배경 찾기, 8비트로 줄임) | MIT | [public/ai/cut/LICENSE](public/ai/cut/LICENSE) | https://github.com/ZhengPeng7/BiRefNet |
| U-2-Netp (배경 빨리 찾기) | Apache-2.0 | [public/ai/fast/LICENSE](public/ai/fast/LICENSE) | https://github.com/xuebinqin/U-2-Net |
| MediaPipe BlazeFace (얼굴 찾기, ONNX로 바꿈) | Apache-2.0 | [public/ai/face/LICENSE](public/ai/face/LICENSE) | https://github.com/google-ai-edge/mediapipe |
| Real-ESRGAN general x4v3 (사진 늘리기, ONNX로 바꿈) | BSD-3-Clause | [public/ai/grow/LICENSE](public/ai/grow/LICENSE) | https://github.com/xinntao/Real-ESRGAN |

## 빌드할 때 받아 프로그램에 넣는 것

npm과 Cargo로 받는 구성 요소의 이름은 [package-lock.json](package-lock.json)과 [src-tauri/Cargo.lock](src-tauri/Cargo.lock)에 있습니다. 이름, 주소, 사용 조건 전문은 빌드할 때 [scripts/licenses.ts](scripts/licenses.ts)가 한 파일로 모아 프로그램에 넣습니다. 설치한 N-Vkit의 [정보] 창에서 볼 수 있습니다.
