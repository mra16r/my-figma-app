// Text files on the board. A .txt file dropped on the board (see imageDrop.ts)
// becomes a small card: its name in bold and its first lines. The card is a
// rectangle with a label, and the whole text is kept on it in customData.file, so
// it's saved, copied and duplicated with the card (a copy: the file on the computer
// isn't read again). Double-clicking the card (or Enter, or "Open" in the toolbar)
// shows the text in a reader; the card's own words can't be edited.

import { useEffect, useRef, useState } from "react";
import {
  convertToExcalidrawElements,
  newElementWith,
  restoreElements,
  ROUNDNESS,
  viewportCoordsToSceneCoords,
} from "@excalidraw/excalidraw";
import type { ExcalidrawElement } from "@excalidraw/excalidraw/element/types";
import type { AppState, ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";
import { elementAt } from "./CanvasFeel";
import { BOLD } from "./richText";
import { INTER_FONT, LABEL_PAD, placeLabel, type TextLike } from "./textLayout";

export type TextFile = { name: string; text: string };

/** The text file a card holds (null for anything else). */
export function textFileOf(el: ExcalidrawElement | null | undefined): TextFile | null {
  const file = el && !el.isDeleted && el.customData?.kind === "textfile" ? el.customData.file : null;
  return file && typeof file.text === "string" ? { name: String(file.name || "Text file"), text: file.text } : null;
}

// ---- Dropped files → cards -------------------------------------------------

/** Bigger files aren't put on the board (their text is saved with it). */
export const TEXT_FILE_MAX_BYTES = 1024 * 1024;

export const isTextFileUpload = (file: File) => file.type === "text/plain" || /\.txt$/i.test(file.name);

const CARD_W = 240;
const FONT_SIZE = 12;
const LINE_HEIGHT = 1.5; // Inter's (scripts/patch-excalidraw.mjs)
/** Lines of the file shown under its name. */
const PREVIEW_LINES = 6;
const CARD_H = LABEL_PAD * 2 + (1 + PREVIEW_LINES) * FONT_SIZE * LINE_HEIGHT;
/** Space between cards dropped together. */
const CARD_GAP = 16;
const CARD_FILL = "#ffffff";
const CARD_STROKE = "#c4c4c4";
const CARD_RADIUS = 8;

/** The file's text: UTF-8 or UTF-16, else read as Windows "ANSI" (old Notepad files). */
async function readText(file: File): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let text: string;
  if (bytes[0] === 0xff && bytes[1] === 0xfe) text = new TextDecoder("utf-16le").decode(bytes);
  else if (bytes[0] === 0xfe && bytes[1] === 0xff) text = new TextDecoder("utf-16be").decode(bytes);
  else {
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch {
      text = new TextDecoder("windows-1252").decode(bytes);
    }
  }
  return text.replace(/\r\n?/g, "\n");
}

let ruler: CanvasRenderingContext2D | null = null;

/** Width of a line on a card (measured the way Excalidraw measures it). */
function widthOf(text: string, bold: boolean): number {
  ruler ??= document.createElement("canvas").getContext("2d");
  if (!ruler) return text.length * FONT_SIZE * 0.6;
  ruler.font = `${bold ? "bold " : ""}${FONT_SIZE}px Inter, Segoe UI Emoji`;
  return ruler.measureText(text).width;
}

/** As much of the start of `text` as fits with `tail` after it. */
function cut(text: string, tail: string, bold: boolean, maxWidth: number): string {
  let fits = 0;
  let over = text.length;
  while (fits < over) {
    const mid = (fits + over + 1) >> 1;
    if (widthOf(text.slice(0, mid) + tail, bold) <= maxWidth) fits = mid;
    else over = mid - 1;
  }
  if (fits > 0 && /[\uD800-\uDBFF]/.test(text[fits - 1])) fits--; // not through the middle of an emoji
  return text.slice(0, fits).trimEnd() + tail;
}

/** The lines of a card, each cut to fit on one line: the file's name, then its first lines. */
function cardLines(file: TextFile, maxWidth: number): string[] {
  // A long name keeps its ending (".txt").
  const name = widthOf(file.name, true) <= maxWidth ? file.name : cut(file.name.slice(0, -8), `…${file.name.slice(-8)}`, true, maxWidth);
  const lines = file.text
    .slice(0, 4000)
    .split("\n")
    .map((line) => line.replace(/\t/g, "  ").trimEnd());
  while (lines.length && !lines[0]) lines.shift();
  const shown = lines.slice(0, PREVIEW_LINES);
  while (shown.length && !shown[shown.length - 1]) shown.pop();
  return [name, ...shown.map((line) => (widthOf(line, false) <= maxWidth ? line : cut(line.slice(0, 300), "…", false, maxWidth)))];
}

/** A card for this file with its top left corner at (x, y): the rectangle and its label. */
function textFileCard(file: TextFile, x: number, y: number): [ExcalidrawElement, ExcalidrawElement] {
  const lines = cardLines(file, CARD_W - LABEL_PAD * 2 - 2);
  const [card, label] = convertToExcalidrawElements([
    {
      type: "rectangle",
      x,
      y,
      width: CARD_W,
      height: CARD_H,
      backgroundColor: CARD_FILL,
      fillStyle: "solid",
      strokeColor: CARD_STROKE,
      strokeWidth: 1,
      roughness: 0,
      roundness: { type: ROUNDNESS.ADAPTIVE_RADIUS, value: CARD_RADIUS },
      // topLeft: its text sits at the top left (see autoStyle).
      customData: { kind: "textfile", topLeft: true, file },
      label: {
        text: lines.join("\n"),
        fontSize: FONT_SIZE,
        fontFamily: INTER_FONT as AppState["currentItemFontFamily"],
        textAlign: "left",
        verticalAlign: "top",
      },
    },
  ]) as ExcalidrawElement[];
  // The name in bold (richText.ts), then measured and placed the way the app lays text out.
  const marks = lines.map((line, i) => (line ? [[line.length, i === 0 ? BOLD : 0]] : []));
  const styled = newElementWith(label, { customData: { ...label.customData, marks } });
  const measured = restoreElements([styled, card], null, { refreshDimensions: true, repairBindings: true }).find(
    (el) => el.type === "text",
  ) as TextLike | undefined;
  if (!measured || !Number.isFinite(measured.height)) return [card, styled];
  const { width, height, text, customData } = measured;
  const placed = placeLabel(measured, card);
  return [
    placed.container ? newElementWith(card, placed.container as never) : card,
    newElementWith(styled, { width, height, text, customData, ...placed.text } as never),
  ];
}

/**
 * Cards for the dropped text files, in rows around `at` (or under `top`, when
 * images dropped with them sit there). `tooBig`: names of the files left out.
 */
export async function textFileCards(files: File[], at: { x: number; y: number }, top?: number) {
  const tooBig = files.filter((f) => f.size > TEXT_FILE_MAX_BYTES).map((f) => f.name);
  const read = await Promise.all(
    files.filter((f) => f.size <= TEXT_FILE_MAX_BYTES).map(async (f): Promise<TextFile> => ({ name: f.name, text: await readText(f) })),
  );
  // The lines are measured, so the font has to be there first.
  try {
    const fonts = Promise.all([document.fonts.load(`${FONT_SIZE}px Inter`), document.fonts.load(`bold ${FONT_SIZE}px Inter`)]);
    await Promise.race([fonts, new Promise((r) => setTimeout(r, 2000))]);
  } catch {
    /* measure with whatever is available */
  }
  const cols = Math.ceil(Math.sqrt(read.length));
  const rows = Math.ceil(read.length / cols);
  const left = at.x - (cols * CARD_W + (cols - 1) * CARD_GAP) / 2;
  const firstTop = top ?? at.y - (rows * CARD_H + (rows - 1) * CARD_GAP) / 2;
  const cards = read.map((file, i) =>
    textFileCard(file, left + (i % cols) * (CARD_W + CARD_GAP), firstTop + Math.floor(i / cols) * (CARD_H + CARD_GAP)),
  );
  return { cards, tooBig };
}

// ---- Reader ----------------------------------------------------------------

const OPEN_EVENT = "mfa-open-text-file";
let readerOpen = false;

/** True while a text file is open in the reader (keys then go to it, not to the board). */
export const textFileReaderOpen = () => readerOpen;

/** Shows this card's text in the reader. */
export function openTextFile(cardId: string) {
  document.dispatchEvent(new CustomEvent<string>(OPEN_EVENT, { detail: cardId }));
}

const isCanvas = (t: EventTarget | null): t is HTMLCanvasElement =>
  t instanceof HTMLCanvasElement && t.classList.contains("interactive");

/** The reader, and what opens it: a double click on a card, Enter, or the toolbar's "Open". */
export function TextFileReader({ api }: { api: ExcalidrawImperativeAPI }) {
  const [file, setFile] = useState<TextFile | null>(null);
  const body = useRef<HTMLPreElement>(null);

  useEffect(() => {
    const fileOf = (id: string | null | undefined) => (id ? textFileOf(api.getSceneElements().find((el) => el.id === id)) : null);

    const onOpen = (e: Event) => {
      const opened = fileOf((e as CustomEvent<string>).detail);
      if (opened) setFile(opened);
    };

    // Before Excalidraw gets the double click (it would start typing in the card).
    const onDouble = (e: MouseEvent) => {
      if (!isCanvas(e.target)) return;
      const s = api.getAppState();
      if (s.activeTool.type !== "selection" || s.editingTextElement) return;
      const p = viewportCoordsToSceneCoords({ clientX: e.clientX, clientY: e.clientY }, s);
      const opened = textFileOf(elementAt(api.getSceneElements(), p, s.zoom.value));
      if (!opened) return;
      e.preventDefault();
      e.stopPropagation();
      setFile(opened);
    };

    // Enter on a selected card opens it too.
    const onKey = (e: KeyboardEvent) => {
      if (readerOpen || e.key !== "Enter" || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
      const target = e.target instanceof Element ? e.target : null;
      if (target?.closest("input, textarea, button, [contenteditable='true'], .excalidraw-wysiwyg")) return;
      const s = api.getAppState();
      const ids = Object.keys(s.selectedElementIds);
      const opened = !s.editingTextElement && ids.length === 1 ? fileOf(ids[0]) : null;
      if (!opened) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      setFile(opened);
    };

    // Any other way into typing in a card (a double tap, the text tool): end it, open the file.
    let ending = false;
    const offChange = api.onChange((_elements, s) => {
      const editing = s.editingTextElement as { containerId?: string | null } | null;
      const opened = ending ? null : fileOf(editing?.containerId);
      if (!opened) return;
      ending = true;
      setTimeout(() => {
        ending = false;
        // (Escape ends typing and keeps the text as it was.)
        document.querySelector(".excalidraw-wysiwyg")?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", cancelable: true }));
        setFile(opened);
      });
    });

    document.addEventListener(OPEN_EVENT, onOpen);
    window.addEventListener("dblclick", onDouble, true);
    window.addEventListener("keydown", onKey, true);
    return () => {
      offChange();
      document.removeEventListener(OPEN_EVENT, onOpen);
      window.removeEventListener("dblclick", onDouble, true);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [api]);

  // While it's open: keys stay in the reader (Delete, arrows… would act on the board behind).
  useEffect(() => {
    if (!file) return;
    readerOpen = true;
    const before = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    body.current?.focus(); // arrows and Page Down scroll the text
    const onKey = (e: KeyboardEvent) => {
      if (!e.isTrusted) return;
      e.stopPropagation();
      if (e.key === "Escape") {
        e.preventDefault();
        setFile(null);
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "a" && body.current) {
        e.preventDefault(); // all of the file's text, not the whole page
        window.getSelection()?.selectAllChildren(body.current);
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => {
      readerOpen = false;
      window.removeEventListener("keydown", onKey, true);
      before?.focus();
    };
  }, [file]);

  if (!file) return null;
  return (
    <div className="fx-dialog-backdrop" onPointerDown={(e) => e.target === e.currentTarget && setFile(null)}>
      <div className="fx-panel fx-dialog fx-reader" role="dialog" aria-label={file.name}>
        <div className="fx-dialog-head">
          <h2>{file.name}</h2>
          <button type="button" className="fx-icon-button" aria-label="Close" onClick={() => setFile(null)}>
            ✕
          </button>
        </div>
        <pre className="fx-reader-text" ref={body} tabIndex={0}>
          {file.text || <span className="fx-reader-empty">This file is empty.</span>}
        </pre>
      </div>
    </div>
  );
}
