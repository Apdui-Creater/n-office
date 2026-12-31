# N-Vkit

한글(HWP·HWPX), 발표(PPTX·한쇼), 엑셀(XLSX), PDF, Word(DOCX) 문서와 사진을 한곳에서 여는 무료 Windows 프로그램입니다.

**내려받기: https://apdui-creater.github.io/N-dir/n-vkit.html** (Windows 10/11, 64비트)

이 저장소의 [Releases](../../releases)에 있는 파일은 시험판입니다. 쓰실 때에는 위 페이지에서 정식판을 받아 주세요.

이 코드에는 아직 정식판에 들어가지 않은 기능(Word·엑셀·PPT 만들고 고치기 등)이 함께 있습니다.

## 할 수 있는 일

- 사진은 여러 장을 한꺼번에 크기 조절, 압축, 변환, 자르기, 돌리기, 워터마크, 보정, 가리기, 여백 넣기, 배경 제거, 확대, 이어 붙이기를 할 수 있고, 원본은 그대로 두고 새 파일을 만듭니다. 가릴 얼굴을 찾아 주기도 합니다. 배경과 얼굴을 찾고 사진을 늘리는 일도 이 컴퓨터 안에서 합니다.
- Word, 엑셀, PPT 문서는 새로 만들고, 내용과 모양을 고쳐 원본에 저장할 수 있습니다. 고치기 전의 파일은 이 PC 에 남겨 두어 되돌릴 수 있습니다.
- PDF는 합치고, 페이지를 옮기거나 돌리거나 지우고, 여러 파일로 나누고, JPG·PNG로 바꿀 수 있습니다. 용량을 줄이고, 페이지 번호와 워터마크를 넣고, 여백을 자를 수도 있습니다. 사진은 PDF로 묶고, 한글·Word·PPT·엑셀은 PDF로 바꿀 수 있습니다. 한글과 PDF는 글과 표를 고칠 수 있는 Word나, 페이지마다 그림 한 장인 PPT, 글과 표만 담은 Markdown으로 바꿀 수도 있습니다. 스캔한 PDF는 글자를 읽어 찾고 복사할 수 있는 PDF나 고칠 수 있는 Word로 만듭니다. 글자를 읽는 일도 모두 이 컴퓨터 안에서 합니다. 여러 문서와 사진을 묶어 한 문서처럼 이어서 보고 발표할 수도 있습니다. 한글 문서는 합치고, 나누고, HWP와 HWPX를 서로 바꾸고, 여러 문서의 글을 한꺼번에 바꾸고, 엑셀 명단으로 누름틀을 채우고, 암호를 걸거나 풀고, 그림을 꺼내고, 작성자 정보와 메모를 지울 수 있습니다. 이때도 원본은 그대로 둡니다.
- 문서의 글을 마우스로 끌어 복사하고, 메모를 붙이고, 형광펜은 펜으로 긋듯이 칠할 수 있습니다. 스캔한 PDF처럼 글자가 없는 곳에도 칠해집니다. 표시는 원본이 아니라 프로그램에 남고, 원하면 표시를 넣은 PDF로 저장합니다.
- PDF에 형광펜, 글, 메모, 도장 그림을 얹고, 양식을 채우고, 보이면 안 되는 곳을 밑의 글까지 지우며 가리고, 여는 암호를 걸거나 풀 수도 있습니다.
- 개정 전후의 규정이나 계약서를 나란히 놓고 바뀐 조문과 문장을 찾아, 두 칸 대비표로 복사할 수 있습니다.
- 여러 단계를 이어서 한 번에 하고, 그 단계를 이름 붙여 저장해 시작 화면에서 다시 쓸 수 있습니다.
- 여러 파일의 이름을 한꺼번에 바꾸고 되돌릴 수 있습니다. 도구 가운데 원본을 건드리는 것은 이것뿐이고, 바꾸는 것도 이름뿐입니다.
- 엑셀을 볼 때에는 셈하지 않고 파일에 저장된 값을 보여 줍니다. [수정]을 누르면 다시 셈합니다.
- 문서는 PC 안에서만 처리하고 외부로 보내지 않습니다. 인터넷에는 새 정식판이 나왔는지 물을 때만 연결합니다.

## 문의

오류 보고와 개선 제안: ndir.supply@gmail.com (회사 내부 문서는 붙이지 말아 주세요)

## 사용 조건

소스 코드는 읽어 볼 수 있게만 공개한 것이며 오픈소스가 아닙니다. 허락 없이 복사하거나 고치거나 다시 배포할 수 없습니다. 자세한 것은 [LICENSE.md](LICENSE.md)에 있고, 글꼴과 오픈소스 구성 요소의 사용 조건은 [THIRD-PARTY.md](THIRD-PARTY.md)에 있습니다.

## 구조

- `src-tauri/` 창과 파일을 다루는 Rust 코드. 탭마다 문서 하나를 배정하고, 화면은 자기 탭의 문서만 읽습니다. 홈은 하나뿐이고 문서와 묶음은 언제나 새 탭에 엽니다(`windows.rs`). 탭을 만들고 옮기고 창에서 빼내는 것은 `tabs.rs`, 탭 줄 화면은 `src/tabs.ts` 가 합니다.
- `src/detect.ts` 확장자가 아니라 내용으로 형식을 가립니다.
- `src/engines/` 형식별 엔진. 모두 `types.ts` 의 공통 규칙을 따릅니다.
- `src/excel/` 엑셀을 읽고 페이지로 나누는 곳. `book.ts` 가 파일을 읽고, `value.ts` 가 표시 형식대로 적고, `conditions.ts` 와 `table-style.ts` 가 조건부 서식과 표 모양을 정하고, `pages.ts` 가 페이지를 나눕니다. 차트와 그림은 `drawing.ts` 가 PPT 모양으로 바꿔 PPT 엔진이 그립니다.
- `src/panel.ts`, `src-tauri/src/panels.rs` 따로 뜨는 도움말·설정·정보 창. 새 정식판은 `update.rs` 가 내려받는 사이트의 `n-vkit.txt` 에서 찾습니다. 정식판을 올릴 때 그 파일의 버전도 고칩니다.
- `src/engines/hwp-check.ts` 한글 엔진이 글을 겹치거나 빠뜨린 페이지를 찾습니다.
- `src-tauri/src/recent.rs` 최근 문서와 보던 페이지, 확대율을 저장합니다. 문서 내용은 저장하지 않습니다.
- `src/side.ts` 왼쪽 칸(목차, 페이지 미리보기, 검색). `content.ts` 가 읽은 글을 `search.ts` 와 `outline.ts` 가 씁니다.
- `src/show.ts` 발표를 이끄는 창. `deck.ts` 가 페이지를 넘기는 규칙, `slide.ts` 가 한 페이지를 보여 주는 화면, `presenter.ts` 가 발표자 화면입니다.
- `src/audience.ts` 청중 화면 창. 발표를 시작할 때의 문서를 받아 따로 열고, `link.ts` 의 말로 이야기합니다.
- `src/notebook.ts` 발표노트를 저장하고 복원합니다. 문서가 바뀌면 `note-links.ts` 가 페이지를 다시 찾습니다.
- `src-tauri/src/show.rs`, `notes.rs` 발표 창과 모니터, 노트 파일을 다룹니다.
- `src/summary.ts` 문서에서 핵심 문장과 핵심어를 고릅니다. 새 문장을 만들지 않습니다.
- `src/library.ts`, `indexer.ts` 전체 문서 검색과 뒤에서 하는 색인. 저장과 검색은 `src-tauri/src/index.rs` 가 SQLite 로 합니다. 색인한 뒤 파일이 바뀌었는지는 크기, 수정 시각, 파일 시스템의 변경 시각으로 보고, 애매하면 뒤에서 내용을 읽어 확인합니다.
- `src/images/photo.ts` 사진 한 장을 보여 주는 화면. 넘겨 보기와 저장은 `src-tauri/src/images.rs` 가 합니다.
- `src/pdf/private.ts`, `seek.ts` 가릴 민감정보를 찾습니다. `private.ts` 가 글에서 찾는 규칙이고, `seek.ts` 가 페이지를 읽어(그림이면 글자를 인식해) 가릴 자리로 바꿉니다.
- `src/pdf/original.ts` PDF 도구가 쓸 원본을 읽습니다. 화면에 보인 것과 다른 내용이 저장되지 않게 하고, 원본을 읽지 못하면 열어 둔 내용을 씁니다.
- `src-tauri/src/drops.rs` 다른 프로그램에서 끌어온 파일을 받습니다. 시험은 `tests/drop.ps1` 로 실제로 끌어 봅니다.
- `src/marker.ts` 글을 끌어 고르고 복사하고, 형광펜과 메모를 다룹니다. 마우스가 가리킨 글자는 `caret.ts` 가 찾고(글자를 가르는 일은 `letters.ts`), 표시의 모양과 자리는 `lights.ts` 가 셈하고, 왼쪽 칸의 목록은 `lights-pane.ts` 입니다. 표시는 발표노트와 같은 파일에 저장합니다. 암호 문서에서는 칠한 글을 남기지 않습니다.
- `src/edit/` Word, 엑셀, PPT 문서 고치기. `desk.ts` 가 저장과 초안, 되돌리기를 맡는 화면이고, 편집 부품은 `word.ts`, `sheet.ts`, `slide.ts` 안에서만 씁니다. 부품의 화면은 감추고 N-Vkit 의 도구 줄(`bar.ts`, `sheet-bar.ts`, `slide-bar.ts`, 함께 쓰는 것은 `tools.ts`)이 그 명령을 대신 부릅니다. Word 의 수정내역은 `changes.ts`(목록)와 `tracks.ts`(묶기와 시각), PPT 의 선과 도형 그리기는 `board.ts`(끌기), `lines.ts`(셈), `shapes.ts`(도형 목록)가 맡습니다. PPT 부품이 PowerPoint 와 다르게 적는 것은 `slide-fix.ts` 가 바로잡고, 쓰지 않는 인터넷 부품은 `absent.ts` 로 갈아 끼워 빼 둡니다. 한글 글꼴(`fonts.ts`)과 Enter(`enter.ts`)는 Word 와 다르게 도는 것을 바로잡습니다. 고칠 수 있는 문서인지와 저장한 파일이 온전한지는 `guard.ts` 가 봅니다. 파일에 쓰고 백업하는 일은 `src-tauri/src/edit.rs` 가 합니다. 새 문서의 바탕은 `scripts/blank.ts` 로 만듭니다.
- `src/fonts.css` 함께 넣은 공개 글꼴.
- `src/turned.ts` 문서를 돌려서 보여 주는 겉옷 엔진. 고르는 창은 `turn-menu.ts` 이고, 돌린 대로 저장하는 일은 PDF 도구의 [페이지 정리]가 합니다.
- `src/file-tools.ts` 문서나 사진을 보다가 누르는 도구 단추에 형식마다 무엇을 보여 줄지 정합니다. 펼치는 화면은 `main.ts` 에 있습니다.
- `src/images/tools.ts` 사진 도구 화면. 처리는 `edit.worker.ts` 가 화면과 따로 하고, 크기와 자리 계산은 `edit.ts` 에 있습니다.
- `src/ai/` 배경과 얼굴을 찾고 사진을 늘립니다. `helper.ts` 가 일을 나눠 맡기고, `ai.worker.ts` 가 `public/ai/` 의 모델을 돌리고, 모델에 넣고 꺼내는 셈은 `photo.ts` 에 있습니다. 글자 인식도 여기의 `pool.ts` 와 `ort.ts` 를 씁니다.
- `src-tauri/src/assoc.rs` 파일 형식마다 제 아이콘이 보이게 Windows 에 등록합니다. 설치할 때 `--register`, 제거할 때 `--unregister` 로 부르고, 설치 창에서 고른 종류를 기본 앱으로 이을 때 `--defaults` 로 부릅니다. 다른 기본 앱이 정해진 형식은 Windows 가 막아 두므로 바꾸지 않습니다. 대신 `--ask` 가 확인용 파일(`src-tauri/samples`)을 열어 Windows 의 "앱 선택" 창을 띄우고, 그 창이 다시 뜨지 않는 형식만 Windows 설정으로 안내합니다. 직접 그린 아이콘은 `src-tauri/file-icons`, 안내 화면은 `src/default-apps.ts` 에 있습니다.
- `src/compare/comparer.ts` 두 문서 비교 화면. `clauses.ts` 가 글을 조문이나 문단으로 나누고, `diff.ts` 가 짝을 찾아 바뀐 자리를 셈하고, `pages.ts` 가 원본 페이지에 칠해 보여 줍니다. 마크업 버전은 `markup.ts` 가 두 문서를 Word 로 맞추고 `redline.ts` 가 변경 내용 추적으로 적습니다(XML 은 `tree.ts` 가 읽고 씁니다).
- `src/pdf/organizer.ts` PDF 도구 화면. `grid.ts` 가 끌어서 순서를 바꾸는 판, `thumbs.ts` 가 보이는 페이지만 그리는 그림, `order.ts` 가 나눌 범위 계산입니다.
- `src/pdf/assemble.ts` 고른 페이지만 새 PDF 로 옮깁니다. 뺀 페이지는 링크나 양식을 거쳐서도 새 파일에 들어가지 않습니다. 화면과 따로 `assemble.worker.ts` 에서 돕니다.
- `src/pdf/easel.ts` 페이지를 크게 펼쳐 표시를 얹고 양식을 채우는 판. 문서에서 칸과 글줄의 자리는 `sheet.ts` 가 찾고, 새 PDF 에는 `marks.ts` 와 `answers.ts` 가 넣습니다. 글꼴은 `letters.ts` 가 쓴 글자만 담습니다. 가린 페이지는 `assemble.ts` 가 원래 페이지 대신 그림만 넣습니다.
- `src/pdf/photos.ts` 사진을 PDF 페이지로 만듭니다. 용지 위의 자리는 `paper.ts` 가 셈하고, 페이지를 그림으로 바꾸는 일은 `export.ts` 가 합니다.
- `src/word/` Word 와 PPT 로 바꾸기. 한글은 `hwpx.ts` 가 문서에 적힌 그대로 읽고, PDF 는 `pdf.ts` 가 글자와 선의 자리를 모으고 `layout.ts` 가 문단과 표를 짐작해 짭니다. 둘 다 `model.ts` 의 모양으로 모아 `docx.ts` 가 저장합니다. `markdown.ts` 는 같은 것을 Markdown 으로 적고, `slides.ts` 는 페이지 그림 PPT 를 만듭니다.
- `src/hwp/` 한글 도구. `bench.ts` 가 화면이고, 일은 `work.ts` 가 화면과 따로(`hwp-tools.worker.ts`) 합니다. 합치기(`join.ts`)와 나누기(`split.ts`)는 HWPX 꾸러미(`package.ts`)를 고쳐서 하고, 만든 파일은 다시 열어 글이 그대로인지 본 뒤에 저장합니다. 배포용 문서의 제한은 풀지 않습니다. `roster.ts` 가 엑셀 명단을 읽습니다.
- `src/deck/` 한쇼·PPT 도구. `bench.ts` 가 화면이고, `build.ts` 가 고른 슬라이드와 그것이 가리키는 부품(레이아웃, 노트, 차트, 그림)만 골라 새 파일로 묶습니다. 슬라이드의 내용은 다시 쓰지 않습니다. 묶은 파일은 다시 열어 확인한 뒤 저장합니다. 일은 화면과 따로(`deck.worker.ts`) 합니다.
- `src/rename/` 이름 한꺼번에 바꾸기. `plan.ts` 가 새 이름을 셈하고, `src-tauri/src/rename.rs` 가 바꾸고 되돌립니다.
- `src-tauri/hooks.nsh` 설치할 때 옛 이름(N-office)의 프로그램을 지우고, 기본 앱으로 쓸 파일 종류를 고르는 화면을 넣습니다(시험은 `tests/installer.ps1`). `identifier` 는 노트와 기록이 이어지도록 옛 이름 그대로 둡니다.
- `src/viewer.ts` 페이지를 이어 보여 주는 화면. 보이는 페이지만 그립니다.

## 색인 끄기(관리자)

`%ProgramData%\N-Vkit\policy.json` 에 `{"index": false}` 를 두면 모든 사용자의 색인이 꺼지고 켤 수 없습니다.

## 개발

```
npm ci
npm test                # 형식 구분, 한글 페이지 검사, 검색, 목차, 발표, 노트, 한글 도구 시험
npx tauri dev           # 실행
npx tauri build         # 설치 파일
```

무엇을 어느 시험이 확인하는지는 [tests/EVIDENCE.md](tests/EVIDENCE.md)에 있습니다.
`tests/fixtures/` 에는 직접 만든 문서만 둡니다. 회사 자료나 받은 문서는 올리지 않습니다.
화면만 볼 때는 `N_OFFICE_CORPUS=<문서 폴더> npm run dev` 뒤 `http://localhost:5173/?file=/@fs/<문서 경로>` 를 엽니다.

## 문서 엔진

| 형식 | 엔진 | 라이선스 |
| --- | --- | --- |
| HWP·HWPX | [@rhwp/core](https://www.npmjs.com/package/@rhwp/core) | MIT |
| PPTX | [@aiden0z/pptx-renderer](https://www.npmjs.com/package/@aiden0z/pptx-renderer) | Apache-2.0 |
| XLSX | 직접 만듦, 표시 형식은 [numfmt](https://www.npmjs.com/package/numfmt), 차트는 PPTX 엔진 | MIT |
| PDF | [pdfjs-dist](https://www.npmjs.com/package/pdfjs-dist) | Apache-2.0 |
| DOCX | [docx-preview](https://www.npmjs.com/package/docx-preview) | Apache-2.0 |
| DOCX 고치기 | [docx-vanilla-viewer](https://www.npmjs.com/package/docx-vanilla-viewer) | Apache-2.0 |
| XLSX 고치기 | [xlsx-vanilla-viewer](https://www.npmjs.com/package/xlsx-vanilla-viewer) | Apache-2.0 |
| PPTX 고치기 | [pptx-vanilla-viewer](https://www.npmjs.com/package/pptx-vanilla-viewer) | Apache-2.0 |
| PDF 글꼴 | [@cantoo/fontkit](https://www.npmjs.com/package/@cantoo/fontkit), [Noto Sans KR](https://www.npmjs.com/package/@expo-google-fonts/noto-sans-kr) | MIT, OFL-1.1 |
| PDF 만들기 | [@cantoo/pdf-lib](https://www.npmjs.com/package/@cantoo/pdf-lib) | MIT |
