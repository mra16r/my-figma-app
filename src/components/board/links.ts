// Links, like FigJam. A web address pasted on the board becomes a text that is a
// link, and one pasted into a text being typed makes that text a link. The words of
// a link are underlined (richText.ts draws them); clicking them opens the link in a
// new tab, Ctrl+click (⌘+click on Mac) edits them, and dragging still moves them.
// A link is Excalidraw's own `link` on what gets selected: the text itself, or the
// sticky note / shape the text is in (the toolbar's link button sets the same one).
// Excalidraw is patched (scripts/patch-excalidraw.mjs) to hand pasted text to
// __mfaPastedText before it goes on the board (instead of embedding YouTube & co),
// and to leave out its little link button for these texts (__mfaLinkText).

import { useEffect } from "react";
import { CaptureUpdateAction, newElementWith, viewportCoordsToSceneCoords } from "@excalidraw/excalidraw";
import type { ExcalidrawElement, ExcalidrawTextElement } from "@excalidraw/excalidraw/element/types";
import type { ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";
import { elementAt, hits } from "./CanvasFeel";
import { elementById, redrawAll } from "./darkInk";

type Get = (id: string) => ExcalidrawElement | undefined;

/** Fired on the document by the text editor when a web address is pasted into a text. */
export const LINK_PASTE_EVENT = "mfa-link-paste";
export type LinkPasteDetail = { textId: string; url: string };

/** The link for text that is just a web address ("www." gets https:// in front), else null. */
export function linkFromText(text: string): string | null {
  const t = text.trim();
  if (!/^(https?:\/\/|www\.)[^\s<>"]+$/i.test(t) || /^www\.[^.]*$/i.test(t)) return null;
  return /^www\./i.test(t) ? `https://${t}` : t;
}

/** Links a click opens: web pages, email addresses, phone numbers (never scripts). */
const opensOnClick = (link: string | null | undefined): link is string => !!link && /^(https?:|mailto:|tel:)/i.test(link.trim());

const hasWords = (el: ExcalidrawElement | undefined): el is ExcalidrawTextElement =>
  !!el && el.type === "text" && !el.isDeleted && !!el.originalText.trim();

/** The text shown as a link for this element: itself, or the text in its sticky / shape. */
function linkedText(el: ExcalidrawElement, get: Get): ExcalidrawTextElement | null {
  if (el.isDeleted || !opensOnClick(el.link)) return null;
  if (el.type === "text") return !el.containerId && hasWords(el) ? el : null;
  const id = el.boundElements?.find((b) => b.type === "text")?.id;
  const text = id ? get(id) : undefined;
  return hasWords(text) ? text : null;
}

/** True when this text is drawn as a link (underlined). */
export function isLinkText(el: ExcalidrawElement): boolean {
  if (el.type !== "text") return false;
  const owner = el.containerId ? elementById(el.containerId) : el;
  return !!owner && linkedText(owner, elementById)?.id === el.id;
}

const isCanvas = (t: EventTarget | null): t is HTMLCanvasElement =>
  t instanceof HTMLCanvasElement && t.classList.contains("interactive");

/** The element whose link is under the pointer (its words, not the rest of its sticky). */
function linkAt(api: ExcalidrawImperativeAPI, clientX: number, clientY: number): ExcalidrawElement | null {
  const s = api.getAppState();
  if (s.activeTool.type !== "selection" || s.editingTextElement || s.newElement || s.selectionElement) return null;
  const p = viewportCoordsToSceneCoords({ clientX, clientY }, s);
  const all = api.getSceneElements();
  const tol = 2 / s.zoom.value;
  // What a click would pick; a link below it is covered (sections don't cover).
  const top = elementAt(all, p, s.zoom.value);
  const cover = top && top.type !== "frame" && top.type !== "magicframe" ? top : null;
  for (let i = all.length - 1; i >= 0; i--) {
    const el = all[i];
    if (el.type === "text" && el.containerId) continue; // (found through its shape)
    const text = linkedText(el, elementById);
    if (text && hits(text, p, tol)) return el;
    if (el === cover) return null;
  }
  return null;
}

/** Starts editing the text under this point, the way a double click does. */
function editTextAt(canvas: HTMLCanvasElement, clientX: number, clientY: number) {
  canvas.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, cancelable: true, clientX, clientY, view: window }));
}

/** Pasting, clicking and drawing links on the board. */
export function useLinks(api: ExcalidrawImperativeAPI | null): void {
  // A text drawn underlined or not only changes with its own link, or with its
  // shape's link: then the text itself didn't change, so have everything redrawn.
  useEffect(() => {
    if (!api) return;
    let drawn = "";
    let frame = 0;
    const check = (elements: readonly ExcalidrawElement[]) => {
      let now = "";
      for (const el of elements) {
        const text = el.link ? linkedText(el, elementById) : null;
        if (text) now += `${text.id},`;
      }
      if (now === drawn) return;
      drawn = now;
      redrawAll();
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() =>
        api.updateScene({ elements: api.getSceneElementsIncludingDeleted(), captureUpdate: CaptureUpdateAction.NEVER }),
      );
    };
    check(api.getSceneElementsIncludingDeleted());
    const off = api.onChange((elements) => check(elements));
    return () => {
      off();
      cancelAnimationFrame(frame);
    };
  }, [api]);

  // A web address pasted into a text being typed: the text (or its sticky) links to it.
  useEffect(() => {
    if (!api) return;
    const onPaste = (event: Event) => {
      const { textId, url } = (event as CustomEvent<LinkPasteDetail>).detail;
      const all = api.getSceneElementsIncludingDeleted();
      const text = all.find((el) => el.id === textId);
      if (!text || text.type !== "text") return;
      const ownerId = text.containerId ?? text.id;
      api.updateScene({
        elements: all.map((el) => (el.id === ownerId ? newElementWith(el, { link: url }) : el)),
        captureUpdate: CaptureUpdateAction.EVENTUALLY, // one undo step with the typing
      });
    };
    document.addEventListener(LINK_PASTE_EVENT, onPaste);
    return () => document.removeEventListener(LINK_PASTE_EVENT, onPaste);
  }, [api]);

  // Click the words of a link to open it, Ctrl+click to edit them; a hand over them.
  useEffect(() => {
    if (!api) return;
    let down: { id: string; x: number; y: number; edit: boolean } | null = null;
    let hoverCanvas: HTMLCanvasElement | null = null;
    let pointer: { x: number; y: number; target: EventTarget | null } | null = null;
    let frame = 0;
    let lastOpen = 0;

    const setHover = (canvas: HTMLCanvasElement | null, link: string | null, edit: boolean) => {
      if (hoverCanvas && hoverCanvas !== canvas) {
        hoverCanvas.classList.remove("fx-link-hover", "fx-link-edit");
        hoverCanvas.removeAttribute("title");
      }
      hoverCanvas = canvas;
      if (!canvas) return;
      canvas.classList.toggle("fx-link-hover", !!link);
      canvas.classList.toggle("fx-link-edit", !!link && edit);
      if (link) canvas.title = link;
      else canvas.removeAttribute("title");
    };

    const updateHover = (edit: boolean) => {
      frame = 0;
      if (!pointer || !isCanvas(pointer.target)) return setHover(null, null, false);
      const el = linkAt(api, pointer.x, pointer.y);
      setHover(pointer.target, el?.link ?? null, edit);
    };

    const onMove = (ev: PointerEvent) => {
      pointer = { x: ev.clientX, y: ev.clientY, target: ev.target };
      if (ev.buttons) return setHover(null, null, false);
      const edit = ev.ctrlKey || ev.metaKey;
      if (!frame) frame = requestAnimationFrame(() => updateHover(edit));
    };

    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === "Control" || ev.key === "Meta") updateHover(ev.type === "keydown");
    };

    const onDown = (ev: PointerEvent) => {
      down = null;
      if (ev.button !== 0 || ev.shiftKey || ev.altKey || !isCanvas(ev.target)) return;
      const el = linkAt(api, ev.clientX, ev.clientY);
      if (el) down = { id: el.id, x: ev.clientX, y: ev.clientY, edit: ev.ctrlKey || ev.metaKey };
    };

    const onUp = (ev: PointerEvent) => {
      const press = down;
      down = null;
      if (!press || Math.hypot(ev.clientX - press.x, ev.clientY - press.y) > 4) return; // a drag
      const canvas = document.querySelector<HTMLCanvasElement>(".fx-board canvas.interactive");
      const el = linkAt(api, ev.clientX, ev.clientY);
      if (!canvas || !el || el.id !== press.id || !opensOnClick(el.link)) return;
      if (press.edit) {
        // After Excalidraw has finished with this click.
        const { clientX, clientY } = ev;
        setTimeout(() => editTextAt(canvas, clientX, clientY));
        return;
      }
      const now = Date.now();
      if (now - lastOpen < 600) return; // (a double click opens it once)
      lastOpen = now;
      window.open(el.link.trim(), "_blank", "noopener,noreferrer");
    };

    window.addEventListener("pointermove", onMove, { passive: true });
    window.addEventListener("pointerdown", onDown, { capture: true, passive: true });
    window.addEventListener("pointerup", onUp, { passive: true });
    window.addEventListener("keydown", onKey);
    window.addEventListener("keyup", onKey);
    return () => {
      cancelAnimationFrame(frame);
      setHover(null, null, false);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerdown", onDown, { capture: true });
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("keyup", onKey);
    };
  }, [api]);
}

// Hooks the patched Excalidraw looks for.
const hooks = globalThis as unknown as {
  __mfaPastedText?: (texts: ExcalidrawTextElement[], isPlainPaste: boolean) => void;
  __mfaLinkText?: (el: ExcalidrawElement, elementsMap: ReadonlyMap<string, ExcalidrawElement>) => boolean;
};
// Pasted lines that are web addresses become links (Ctrl+Shift+V pastes just the text).
hooks.__mfaPastedText = (texts, isPlainPaste) => {
  if (isPlainPaste) return;
  for (const text of texts) {
    const url = linkFromText(text.originalText);
    if (url) (text as { link: string | null }).link = url; // (new elements, not on the board yet)
  }
};
hooks.__mfaLinkText = (el, elementsMap) => !!linkedText(el, (id) => elementsMap.get(id));
