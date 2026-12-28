/** Built-in Korean business document templates. Every `create()` returns a fresh document. */
import {
  DEFAULT_PARAGRAPH_STYLE,
  DEFAULT_TEXT_STYLE,
  createEmptyDocument,
  type BlockNode,
  type BorderSpec,
  type DDoocsDocument,
  type InlineNode,
  type PageSetup,
  type ParagraphStyle,
  type TableCellNode,
  type TableRowNode,
  type TextStyle,
} from "../types/document";

export interface DocumentTemplate {
  id: string;
  name: string;
  category: string;
  description: string;
  badge: string;
  create: () => DDoocsDocument;
}

/* --------------------------------- Builders ------------------------------- */

const uid = () => crypto.randomUUID();

const text = (value: string, style: Partial<TextStyle> = {}): InlineNode => ({
  type: "text",
  text: value,
  style: { ...DEFAULT_TEXT_STYLE, ...style },
});

const chip = (value: string, chipType: "date" | "status" = "status"): InlineNode => ({
  type: "smart_chip",
  text: value,
  chipType,
  style: { ...DEFAULT_TEXT_STYLE },
});

type Content = string | InlineNode[];

const toInlines = (content: Content, style: Partial<TextStyle> = {}): InlineNode[] =>
  typeof content === "string" ? (content ? [text(content, style)] : []) : content;

function block(
  type: BlockNode["type"],
  content: Content = "",
  paragraph: Partial<ParagraphStyle> = {},
  style: Partial<TextStyle> = {},
  extra: Partial<BlockNode> = {},
): BlockNode {
  return {
    id: uid(),
    type,
    style: { ...DEFAULT_PARAGRAPH_STYLE, ...paragraph },
    inlines: toInlines(content, style),
    ...extra,
  };
}

const p = (content: Content = "", paragraph?: Partial<ParagraphStyle>, style?: Partial<TextStyle>) =>
  block("paragraph", content, paragraph, style);

const heading = (
  level: number,
  content: string,
  paragraph: Partial<ParagraphStyle> = {},
  style: Partial<TextStyle> = {},
) =>
  block(
    "heading",
    content,
    { spaceBeforePt: 10, spaceAfterPt: 4, ...paragraph },
    { bold: true, fontSizePt: level === 1 ? 18 : level === 2 ? 13 : 11.5, ...style },
    { level },
  );

const item = (content: Content, listType: "bullet" | "ordered" | "task", checked = false, listLevel = 0) =>
  block("list_item", content, {}, {}, {
    listType,
    listLevel,
    ...(listType === "task" ? { checked } : {}),
  });

const callout = (icon: string, content: Content, background: string, border: string) =>
  block(
    "callout",
    content,
    { backgroundColor: background, borderLeftColor: border, spaceBeforePt: 4, spaceAfterPt: 8 },
    {},
    { calloutIcon: icon },
  );

const line = (widthPt = 0.5, color = "#94a3b8"): BorderSpec => ({ style: "solid", widthPt, color });
const NO_LINE: BorderSpec = { style: "none", widthPt: 0, color: "#ffffff" };

interface CellOptions {
  colSpan?: number;
  rowSpan?: number;
  align?: ParagraphStyle["align"];
  background?: string;
  bold?: boolean;
  blocks?: BlockNode[];
}

function cell(content: Content = "", options: CellOptions = {}): TableCellNode {
  const { colSpan = 1, rowSpan = 1, align = "left", background, bold = false, blocks } = options;
  return {
    colSpan,
    rowSpan,
    verticalAlign: "middle",
    paddingPt: 4,
    ...(background ? { backgroundColor: background } : {}),
    borderTop: line(),
    borderBottom: line(),
    borderLeft: line(),
    borderRight: line(),
    blocks: blocks ?? [p(content, { align }, { bold })],
  };
}

/** Shaded, centred label cell. */
const label = (content: string, options: CellOptions = {}) =>
  cell(content, { align: "center", bold: true, background: "#f1f5f9", ...options });

const row = (cells: TableCellNode[], isHeader = false, heightMm?: number): TableRowNode => ({
  isHeader,
  cells,
  ...(heightMm ? { heightMm } : {}),
});

const headerRow = (...labels: string[]) => row(labels.map((value) => label(value)), true);

const table = (colWidthsMm: number[], rows: TableRowNode[]) =>
  block("table", "", {}, {}, { colWidthsMm, rows });

function document(title: string, blocks: BlockNode[], pageSetup: Partial<PageSetup> = {}): DDoocsDocument {
  const doc = createEmptyDocument(title);
  return { ...doc, pageSetup: { ...doc.pageSetup, ...pageSetup }, blocks };
}

const today = () => {
  const d = new Date();
  return `${d.getFullYear()}. ${d.getMonth() + 1}. ${d.getDate()}.`;
};

/* -------------------------------- Templates ------------------------------- */

function blankDocument(): DDoocsDocument {
  return createEmptyDocument();
}

function govNotice(): DDoocsDocument {
  const blue = line(2.25, "#1d4ed8");
  const thin = line(0.5, "#93c5fd");

  // Header table: thick blue top and bottom rules, no left or right edges.
  const headerRows: Array<[string, string]> = [
    ["수신", "내부결재"],
    ["(경유)", ""],
    ["제목", "2027년도 상반기 업무 추진계획 수립 및 자료 제출 요청"],
  ];
  const header = table(
    [30, 140],
    [
      row([cell("", { colSpan: 2, blocks: [p("○○광역시 디지털혁신담당관", { align: "center" }, { bold: true, fontSizePt: 18 })] })]),
      ...headerRows.map(([name, value]) => row([label(name), cell(value, { bold: name === "제목" })])),
    ],
  );
  header.rows!.forEach((r, i, rows) => {
    r.cells.forEach((c) => {
      c.borderTop = i === 0 ? blue : thin;
      c.borderBottom = i === rows.length - 1 ? blue : thin;
      c.borderLeft = NO_LINE;
      c.borderRight = NO_LINE;
    });
  });

  const body = (value: string, indentLeftPt = 0) =>
    p(value, { align: "justify", spaceAfterPt: 6, indentLeftPt: indentLeftPt + 18, indentFirstLinePt: -18 });

  return document("업무 추진계획 자료 제출 요청 (기안문)", [
    header,
    p("", { spaceAfterPt: 4 }),
    body("1. 관련: 기획조정실-1234(2026. 12. 15.) 「2027년도 주요업무계획 수립 지침」"),
    body("2. 위 호와 관련하여 2027년도 상반기 업무 추진계획을 수립하고자 하오니, 각 부서에서는 아래 사항을 참고하여 기한 내 자료를 제출하여 주시기 바랍니다."),
    body("가. 제출 기한: 2027. 1. 15.(금) 18:00까지", 18),
    body("나. 제출 방법: 공문 회신(작성 서식 붙임 참조)", 18),
    body("다. 작성 내용: 핵심 과제, 추진 일정, 소요 예산, 기대 효과", 18),
    p("붙임  업무 추진계획 작성 서식 1부.  끝.", { spaceBeforePt: 10, spaceAfterPt: 14 }),
    table(
      [56.66, 56.67, 56.67],
      [
        headerRow("담당", "팀장", "부서장"),
        row([cell(), cell(), cell()], false, 18),
        row([cell("○○○", { align: "center" }), cell("○○○", { align: "center" }), cell("○○○", { align: "center" })]),
      ],
    ),
    p("○○광역시장", { align: "center", spaceBeforePt: 24, spaceAfterPt: 18 }, { bold: true, fontSizePt: 22, letterSpacingPct: 20 }),
    block("horizontal_rule"),
    p(`시행  디지털혁신담당관-0000 (${today()})          접수`, {}, { fontSizePt: 9 }),
    p("우 00000  ○○광역시 ○○구 ○○로 1  /  홈페이지 주소", {}, { fontSizePt: 9 }),
    p("전화 000-000-0000  /  전송 000-000-0000  /  담당자 전자우편  /  비공개(5)", {}, { fontSizePt: 9 }),
  ]);
}

function weeklyReport(): DDoocsDocument {
  const task = (name: string, owner: string, status: string, progress: string) =>
    row([
      cell(name),
      cell(owner, { align: "center" }),
      cell("", { blocks: [p([chip(status)], { align: "center" })] }),
      cell(progress, { align: "right" }),
    ]);

  return document("주간 업무 보고서", [
    heading(1, "주간 업무 보고서", { align: "center", spaceBeforePt: 0 }),
    p([text("보고일 "), chip(today(), "date"), text("  |  부서: 서비스개발팀  |  작성자: ○○○")], { align: "right", spaceAfterPt: 6 }),
    callout("📌", "이번 주 요약: 핵심 기능 개발은 계획대로 진행 중이며, 외부 연동 일정 1건은 협의가 필요합니다.", "#eff6ff", "#2563eb"),
    heading(2, "1. 금주 추진 실적"),
    table(
      [85, 30, 30, 25],
      [
        headerRow("업무 내용", "담당자", "상태", "진행률"),
        task("사용자 인증 모듈 개선", "김○○", "완료", "100%"),
        task("문서 가져오기/내보내기 기능 개발", "이○○", "진행 중", "70%"),
        task("외부 결재 시스템 연동", "박○○", "지연", "30%"),
      ],
    ),
    heading(2, "2. 차주 추진 계획"),
    item("문서 내보내기 기능 통합 테스트", "task"),
    item("결재 시스템 연동 일정 재협의", "task"),
    item("사용자 매뉴얼 초안 작성", "task"),
    heading(2, "3. 이슈 및 건의 사항"),
    item("연동 대상 기관의 API 명세 제공이 지연되어 일정 조정이 필요함", "bullet"),
  ]);
}

function meetingMinutes(): DDoocsDocument {
  const meta = (name: string, value: Content) =>
    row([label(name), cell(value)]);

  return document("프로젝트 회의록", [
    heading(1, "프로젝트 회의록", { align: "center", spaceBeforePt: 0, spaceAfterPt: 10 }),
    table(
      [35, 135],
      [
        meta("회의명", "신규 서비스 구축 프로젝트 정기 회의"),
        meta("일시", [chip(today(), "date"), text(" 14:00 ~ 15:00")]),
        meta("장소", "본관 3층 대회의실"),
        meta("참석자", "김○○(PM), 이○○(개발), 박○○(디자인), 최○○(QA)"),
        meta("작성자", "○○○"),
      ],
    ),
    heading(2, "안건 1. 개발 일정 점검"),
    item("1차 마일스톤 기능의 80%가 구현 완료되었음", "bullet"),
    item("통합 테스트 환경 구성에 추가로 3일이 필요함", "bullet"),
    heading(2, "안건 2. 화면 설계 검토"),
    item("메인 화면 시안 B안을 기준으로 세부 설계를 진행하기로 함", "bullet"),
    item("모바일 해상도 대응 범위는 다음 회의에서 확정", "bullet"),
    heading(2, "결정 사항 및 액션 아이템"),
    item("테스트 서버 구성 (담당: 이○○, 기한: 1주 이내)", "task"),
    item("B안 상세 화면 설계서 배포 (담당: 박○○, 기한: 다음 회의 전)", "task"),
    item("테스트 시나리오 초안 작성 (담당: 최○○, 기한: 2주 이내)", "task"),
    p("다음 회의: 2주 후 동일 시간", { spaceBeforePt: 10 }),
  ]);
}

function academicPaper(): DDoocsDocument {
  const serif: Partial<TextStyle> = { fontFamily: "Noto Serif KR", fontSizePt: 9.5 };
  const body = (value: string) => p(value, { align: "justify", indentFirstLinePt: 10, lineHeight: 165 }, serif);
  const section = (value: string) => heading(2, value, { align: "center" }, { ...serif, fontSizePt: 11.5 });
  const math = (latex: string) => block("math_block", "", { align: "center" }, {}, { latex });

  return document(
    "학술 논문",
    [
      heading(1, "문서 구조 분석을 위한 계층적 표현 모델 연구", { align: "center", spaceBeforePt: 0 }, { ...serif, fontSizePt: 15 }),
      p("홍길동 · 김연구\n○○대학교 컴퓨터공학과", { align: "center", spaceAfterPt: 8 }, serif),
      callout("📄", [
        text("초록(Abstract)  ", { ...serif, bold: true }),
        text("본 연구는 문서의 논리 구조를 계층적으로 표현하는 모델을 제안하고, 형식 간 변환에서의 구조 보존 성능을 평가한다. 실험 결과 제안 방법은 기존 방법보다 높은 보존율을 보였다.\n주제어: 문서 구조, 형식 변환, 계층적 표현", serif),
      ], "#f8fafc", "#475569"),
      section("I. 서론"),
      body("전자 문서는 다양한 형식으로 유통되며, 형식 간 변환 과정에서 구조 정보가 손실되는 문제가 발생한다. 본 논문은 이를 해결하기 위한 중간 표현 모델을 제안한다."),
      body("기존 연구는 주로 텍스트 추출에 집중하였으나, 표와 수식 같은 복합 요소의 보존은 충분히 다루지 않았다[1]."),
      section("II. 연구 방법"),
      body("문서 D를 블록의 순서열로 정의하고, 원본과 변환 결과의 구조 보존율 S를 다음과 같이 계산한다."),
      math("S(D, D') = \\frac{1}{|D|} \\sum_{i=1}^{|D|} w_i \\cdot \\mathrm{sim}(b_i, b'_i)"),
      body("여기서 wᵢ는 블록 유형별 가중치이며, sim은 두 블록의 속성 일치도를 나타낸다."),
      section("III. 실험 결과"),
      body("공개 문서 표본을 대상으로 구조 보존율을 비교한 결과는 표 1과 같다(수치는 예시)."),
      p("표 1. 방법별 구조 보존율(%)", { align: "center", spaceBeforePt: 4 }, { ...serif, bold: true }),
      table(
        [33.5, 24, 24],
        [
          headerRow("방법", "표", "수식"),
          row([cell("기준 방법"), cell("71.4", { align: "center" }), cell("58.2", { align: "center" })]),
          row([cell("제안 방법", { bold: true }), cell("92.8", { align: "center", bold: true }), cell("89.5", { align: "center", bold: true })]),
        ],
      ),
      section("참고문헌"),
      p("[1] 김연구, \"전자 문서 구조 분석 기법\", 한국정보과학회논문지, 제00권, pp. 1-10, 2025.", { indentLeftPt: 14, indentFirstLinePt: -14 }, { ...serif, fontSizePt: 8.5 }),
      p("[2] G. Hong, \"Hierarchical document representation,\" Proc. of an Example Conference, pp. 11-20, 2024.", { indentLeftPt: 14, indentFirstLinePt: -14 }, { ...serif, fontSizePt: 8.5 }),
    ],
    { columns: 2, showPageNumbers: true },
  );
}

function resume(): DDoocsDocument {
  const center = (value: string) => cell(value, { align: "center" });

  return document("이력서", [
    heading(1, "이 력 서", { align: "center", spaceBeforePt: 0, spaceAfterPt: 10 }),
    heading(2, "인적 사항"),
    table(
      [30, 25, 45, 25, 45],
      [
        row([
          cell("사진", { rowSpan: 4, align: "center" }),
          label("성명"),
          cell("홍길동"),
          label("생년월일"),
          cell("0000. 00. 00."),
        ]),
        row([label("연락처"), cell("010-0000-0000"), label("이메일"), cell("name@example.com")]),
        row([label("주소"), cell("○○시 ○○구 ○○로 00", { colSpan: 3 })]),
        row([label("지원 분야"), cell("소프트웨어 개발 (경력/신입)", { colSpan: 3 })]),
      ],
    ),
    heading(2, "핵심 역량"),
    item("웹 서비스 설계 및 개발: TypeScript, React, Python", "bullet"),
    item("데이터베이스 모델링과 성능 개선 경험", "bullet"),
    item("협업 중심의 문서화와 코드 리뷰", "bullet"),
    heading(2, "경력 사항"),
    p("○○테크 · 선임 개발자 (2023. 03. ~ 현재)", { spaceAfterPt: 2 }, { bold: true }),
    item("사내 문서 관리 시스템 구축 및 운영", "bullet"),
    item("페이지 로딩 시간 단축 (성과 수치를 입력하세요)", "bullet"),
    p("△△소프트 · 개발 인턴 (2022. 06. ~ 2022. 12.)", { spaceBeforePt: 6, spaceAfterPt: 2 }, { bold: true }),
    item("고객 관리 웹 화면 개발 및 테스트 자동화 지원", "bullet"),
    heading(2, "학력 사항"),
    table(
      [50, 85, 35],
      [
        headerRow("기간", "학교 및 전공", "구분"),
        row([center("2017. 03. ~ 2023. 02."), cell("○○대학교 컴퓨터공학과"), center("졸업")]),
        row([center("2014. 03. ~ 2017. 02."), cell("○○고등학교"), center("졸업")]),
      ],
    ),
    heading(2, "자격 사항"),
    table(
      [50, 85, 35],
      [
        headerRow("취득일", "자격명", "발행처"),
        row([center("2022. 08."), cell("정보처리기사"), center("한국산업인력공단")]),
        row([center("2021. 05."), cell("SQL 개발자(SQLD)"), center("한국데이터산업진흥원")]),
      ],
    ),
    p("위의 기재 사항은 사실과 다름이 없습니다.", { align: "center", spaceBeforePt: 24 }),
    p(`${today()}    지원자: 홍길동 (인)`, { align: "right", spaceBeforePt: 8 }),
  ]);
}

export const DOCUMENT_TEMPLATES: DocumentTemplate[] = [
  {
    id: "blank",
    name: "빈 문서",
    category: "기본",
    description: "A4 한컴 공문서 여백의 빈 문서",
    badge: "A4",
    create: blankDocument,
  },
  {
    id: "gov_notice",
    name: "대한민국 행정 표준 공문서 (기안문)",
    category: "공공·행정",
    description: "두문·본문·붙임·결재란·시행 정보를 갖춘 기안문",
    badge: "공문",
    create: govNotice,
  },
  {
    id: "weekly_report",
    name: "주간 업무 보고서",
    category: "업무",
    description: "요약, 금주 실적 표, 차주 계획 체크리스트",
    badge: "보고",
    create: weeklyReport,
  },
  {
    id: "meeting_minutes",
    name: "프로젝트 회의록",
    category: "업무",
    description: "회의 정보, 안건별 논의, 결정 사항과 액션 아이템",
    badge: "회의",
    create: meetingMinutes,
  },
  {
    id: "academic_paper",
    name: "학술 논문 (2단 조판)",
    category: "학술",
    description: "초록, 본문, 수식, 결과 표, 참고문헌의 2단 논문",
    badge: "2단",
    create: academicPaper,
  },
  {
    id: "resume",
    name: "경력 / 신입 이력서",
    category: "채용",
    description: "인적 사항, 핵심 역량, 경력, 학력 및 자격",
    badge: "이력서",
    create: resume,
  },
];
