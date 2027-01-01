export interface HtmlHeadingItem {
  index: number;
  level: number;
  text: string;
}

export interface HtmlSelectionState {
  bold: boolean;
  italic: boolean;
  underline: boolean;
  strikethrough: boolean;
  superscript: boolean;
  subscript: boolean;
  align: "left" | "center" | "right" | "justify";
  fontFamily: string;
  fontSizePt: number;
  color: string;
  highlight: string | null;
  unorderedList: boolean;
  orderedList: boolean;
  blockTag: "p" | "h1" | "h2" | "h3" | "blockquote" | "pre";
  inTable: boolean;
  selectedChars: number;
  hasSelection: boolean;
}

export interface HtmlDocMetrics {
  chars: number;
  charsNoSpace: number;
  words: number;
  bytes: number;
  pages: number;
  currentPage: number;
  headings: HtmlHeadingItem[];
}

export interface HtmlEditorController {
  getSelectionState: () => HtmlSelectionState;
  getMetrics: () => HtmlDocMetrics;
  subscribe: (listener: () => void) => () => void;
  focus: () => void;
  flush: () => string | null;
  exec: (command: string, value?: string) => boolean;
  setFontFamily: (font: string) => void;
  setFontSizePt: (pt: number) => void;
  setTextColor: (color: string) => void;
  setHighlightColor: (color: string | null) => void;
  setBlockTag: (tag: "p" | "h1" | "h2" | "h3" | "blockquote" | "pre") => void;
  setAlign: (align: "left" | "center" | "right" | "justify") => void;
  insertImage: (src: string, alt?: string) => void;
  insertLink: (href: string, text?: string) => void;
  insertTable: (rows: number, cols: number) => void;
  insertHtml: (html: string) => void;
  clearFormatting: () => void;
  scrollToHeading: (index: number) => void;
  scrollToPage: (page: number) => void;
  findMatches: (query: string, matchCase: boolean) => number;
  navigateFind: (delta: number) => { current: number; total: number };
  replaceCurrent: (replacement: string) => boolean;
  replaceAll: (query: string, replacement: string, matchCase: boolean) => number;
  clearFind: () => void;
}
