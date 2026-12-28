import { useCallback, useEffect, useState } from "react";
import { LANGUAGE_NAMES, type IpcResponse, type IpcResult, type PdfTranslationSkip, type PreferredLanguage } from "@learningxxx/contracts";
import { PdfView, type AssetLoader, type PageSnapshot, type PdfOpener } from "./PdfView.tsx";
import type { PageLocation, SelectedText, SelectionIntent } from "./selection.ts";
import { pageList } from "./pdf-navigation.ts";

type Copy = IpcResponse<"library.pdfTranslation">;
/** Reads the translated copy of a PDF an earlier version of the app made, if there is one. */
export type PdfCopyLoader = (assetId: string, language?: PreferredLanguage) => Promise<IpcResult<Copy>>;

const REASON: Record<PdfTranslationSkip["reason"], string> = {
  scanned: "글자층이 없는 스캔 쪽",
  unsupported: "글자가 그림·양식 안에 있는 쪽",
  changed: "번역하지 못한 쪽",
};

/** A PDF, with a switch to its translated copy when one was made before. */
export function TranslatablePdf(props: {
  assetId: string; loadCopy?: PdfCopyLoader | undefined; loadAsset?: AssetLoader | undefined; open?: PdfOpener | undefined;
  onPage?: ((assetId: string, page: number) => void) | undefined;
  onSnapshot?: ((snapshot: PageSnapshot | undefined) => void) | undefined;
  onSelectionAction?: ((selection: SelectedText, intent: SelectionIntent) => void) | undefined;
  location?: PageLocation | undefined;
}) {
  const { assetId, loadCopy, loadAsset, onPage } = props;
  const [copy, setCopy] = useState<Copy>();
  const [showCopy, setShowCopy] = useState(false);
  const [page, setPage] = useState(1);
  // Where to stay when switching between the original and the copy.
  const [stay, setStay] = useState<PageLocation>();

  useEffect(() => {
    setCopy(undefined); setShowCopy(false); setStay(undefined);
    if (!loadCopy) return;
    let alive = true;
    void loadCopy(assetId).then((r) => { if (alive && r.ok) setCopy(r.data); }).catch(() => undefined);
    return () => { alive = false; };
  }, [assetId, loadCopy]);

  const shownBytes = showCopy ? copy?.bytes : undefined;
  // A fresh copy each time: pdf.js may take over the buffer it is given.
  const load = useCallback<AssetLoader>(async (id) => (shownBytes ? shownBytes.slice() : loadAsset?.(id)), [shownBytes, loadAsset]);
  // A place the rest of the app asks for (a chat citation) wins over where the toggle left off.
  useEffect(() => setStay(undefined), [props.location]);
  const trackPage = useCallback((id: string, p: number) => { setPage(p); onPage?.(id, p); }, [onPage]);

  const show = async (language?: PreferredLanguage) => {
    if (language && language !== copy?.language) {
      const r = await loadCopy?.(assetId, language);
      if (!r?.ok) return;
      setCopy(r.data);
    }
    setStay({ id: crypto.randomUUID(), assetId, page });
    setShowCopy(!!language);
  };

  const skippedNote = (Object.keys(REASON) as PdfTranslationSkip["reason"][])
    .map((reason) => [reason, copy?.skipped.filter((s) => s.reason === reason).map((s) => s.page) ?? []] as const)
    .filter(([, pages]) => pages.length).map(([reason, pages]) => `${pageList(pages)}쪽: ${REASON[reason]}`).join(" · ");
  return <>
    {copy?.bytes ? <div className="pdf-translate" role="group" aria-label="PDF 번역본">
      <span className="segmented">
        <button aria-pressed={!showCopy} onClick={() => void show()}>원본</button>
        {copy.languages.map((code) => <button key={code} aria-pressed={showCopy && copy.language === code} onClick={() => void show(code)}>번역본({LANGUAGE_NAMES[code]})</button>)}
      </span>
      <span className="meta">번역된 쪽: {pageList(copy.pages)}</span>
      {skippedNote ? <span className="meta">원본 유지 — {skippedNote}</span> : null}
    </div> : null}
    <PdfView key={`${assetId}:${showCopy ? copy?.language : "original"}`} assetId={assetId} loadAsset={load}
      onSelectionAction={props.onSelectionAction} location={stay ?? props.location} onPage={trackPage} onSnapshot={props.onSnapshot}
      {...(props.open ? { open: props.open } : {})} />
  </>;
}
