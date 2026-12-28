# DDoocs Studio

HTML · PDF · DOC · DOCX · HWP · HWPX 문서를 하나의 데스크톱 프로그램에서 자유롭게 열고, 편집하고, 저장·변환할 수 있는 통합 문서 편집기입니다.

**MS Word**, **Google Docs**, **한컴오피스 한글**의 장점을 결합하고, 시작 시 **로비 화면**에서 최근 문서와 시각적 서식 템플릿을 바로 선택할 수 있습니다.

---

## 주요 기능

### 로비 화면 (시작 허브)
- 앱 실행 시 빈 문서가 아닌 **깔끔한 로비 화면**으로 시작합니다.
- **시각적 A4 미니어처 템플릿 6종**: 빈 문서, 대한민국 행정 표준 공문서(기안문), 주간 업무 보고서, 프로젝트 회의록, 학술 논문(2단 조판), 경력/신입 이력서.
- **최근 문서 / 고정됨(★) / 문서 보관함**: 실시간 검색, 포맷별 필터(`HWPX`/`HWP`/`DOCX`/`DOC`/`PDF`/`HTML`), 목록/카드 보기 전환, 파일 드래그 앤 드롭 열기.

### 3대 오피스 핵심 장점 융합
- **Google Docs**: `/` 슬래시 커맨드, 선택 플로팅 바, 자동 목차 개요(H1~H4), 편집/제안(변경 추적)/읽기 모드, 인라인 스레드 댓글, 버전 기록 스냅샷, 쪽 윤곽 ↔ 연속 웹 보기, 라이트/다크/세피아 테마.
- **MS Word**: 접기/펼치기 가능한 5탭 리본 메뉴(`홈`/`삽입`/`쪽·레이아웃`/`표 도구`/`검토·도구`), 빠른 스타일, 서식 복사(`Alt+C`), 용지/방향/여백/다단/머리말·꼬리말/자동 쪽 번호/워터마크/쪽 테두리, 정규식 찾기·바꾸기(`Ctrl+F`/`Ctrl+H`), LaTeX/KaTeX 실시간 수식 편집기, 인쇄(`Ctrl+P`).
- **한컴오피스 한글**: 다중 문서 탭 바(더블클릭 제목 편집), 가로 mm 눈금자 및 L자 여백 크롭 마크, **1% 단위 자간·장평 조절**(`Alt+Shift+N/W/J/K`), 배분 정렬, `F5` 셀 블록 / `M`(병합) / `S`(나누기) / 공문서 표준 테두리(`gov`) / 블록 계산식(`SUM`/`AVG`), 한글 문자표/특수기호, 겹공백 정리, **200자 원고지 매수·바이트 수** 실시간 집계.

---

## 6대 문서 포맷 양방향 엔진

| 포맷 | 열기 (Import) | 저장 (Export) |
| --- | --- | --- |
| **HWPX** | `hwpxlib 1.0.9` (OWPML) | `hwpxlib 1.0.9` |
| **HWP** | `hwplib 1.1.11` (HWP 5.0) | `hwplib 1.1.11` |
| **DOCX** | `python-docx` + `lxml` OOXML | `python-docx` + `lxml` OOXML |
| **DOC** | 매직바이트 자동 분기 (`Apache POI HWPF` / RTF / DOCX / HTML) | `RTF 1.9.1` (한글 CP949+유니코드, `\expndtw`, `\charscalex`, 병합 표, 이미지) |
| **PDF** | 내장 `ddoocs-source.json` 무손실 복원 + 외부 PDF `PyMuPDF` 구조 추출 & 원본 나란히 비교 뷰어 | `Chrome Headless` (폴백 `PyMuPDF Story`) + `ddoocs-source.json` 내장 |
| **HTML** | `BeautifulSoup4` + `lxml` | 시맨틱 HTML5 + `@page` 인쇄 CSS |

---

## 주요 단축키

| 단축키 | 기능 |
| --- | --- |
| `Ctrl+N` / `Ctrl+O` | 새 문서 탭 / 파일 열기 |
| `Ctrl+S` / `Ctrl+Shift+S` | 저장 / 다른 이름으로 저장 (6대 포맷) |
| `Ctrl+P` | 인쇄 |
| `Ctrl+F` / `Ctrl+H` | 찾기 및 바꾸기 |
| `Ctrl+K` / `Ctrl+Enter` | 하이퍼링크 삽입 / 쪽 나누기 |
| `Alt+C` | 서식(모양) 복사 |
| `Alt+Shift+N` / `Alt+Shift+W` | 자간 -1% / +1% |
| `Alt+Shift+J` / `Alt+Shift+K` | 장평 -1% / +1% |
| `Alt+Shift+Z` / `Alt+Shift+A` | 줄간격 -5% / +5% |
| `F5` (표 내부) | 셀 블록 선택 (1회: 셀, 2회: 행/확장, 3회: 표 전체) |
| `M` / `S` (셀 블록) | 셀 병합 / 셀 나누기 |
| `/` (편집 중) | 슬래시 커맨드 메뉴 |

---

## 설치 및 실행

### 1. 데스크톱 프로그램 설치 (권장)
[Releases](https://github.com/qownsdud/DDoocs/releases)에서 운영체제에 맞는 설치파일을 내려받아 실행하세요.
- **Linux**: `DDoocs Studio-*.deb` (`sudo dpkg -i *.deb`) 또는 `DDoocs Studio-*.AppImage` (`chmod +x *.AppImage && ./*.AppImage`)
- **Windows / macOS**: `.github/workflows/release.yml` 태그 릴리스 빌드로 `.exe` / `.dmg` 자동 생성.

> **참고**: `.hwp`, `.hwpx`, 바이너리 `.doc` 변환에는 시스템에 **Java(JRE 17+)**가 설치되어 있어야 합니다. PDF 고품질 인쇄 출력에는 **Google Chrome / Chromium**을 우선 사용하며, 없을 경우 PyMuPDF 엔진으로 자동 대체됩니다.

### 2. 소스에서 데스크톱 앱 실행 & 패키징
```bash
# 1) Java 브리지 빌드
mkdir -p java-bridge/build/classes
javac -encoding UTF-8 -cp "java-bridge/lib/*" -d java-bridge/build/classes $(find java-bridge/src -name "*.java" | sort)
jar --create --file java-bridge/build/ddoocs-bridge.jar -C java-bridge/build/classes .

# 2) 프론트엔드 빌드
cd frontend && npm install && npm run build && cd ..

# 3) 백엔드 환경 설치 및 데스크톱 실행
cd backend && uv venv .venv && uv pip install --python .venv/bin/python -e ".[dev]" && cd ..
cd desktop && npm install && npm start
```

### 3. 설치파일 직접 빌드 (Linux)
```bash
cd backend && .venv/bin/python ../desktop/generate_icon.py
.venv/bin/pyinstaller --noconfirm --onedir --name ddoocs-backend \
  --hidden-import uvicorn.logging --hidden-import uvicorn.loops.auto \
  --hidden-import uvicorn.protocols.http.auto --hidden-import uvicorn.lifespan.on \
  --hidden-import app.main run_server.py
cd ../desktop && npm run dist:linux
```

### 4. 테스트
```bash
cd backend && .venv/bin/pytest -v
```
