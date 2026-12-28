import { extensionOf, viewTarget } from "./document.ts";
import { deadline, externalUrl, formatSeoul, type Entry } from "./library.ts";
import type { AssetLoader, PageSnapshot, PdfOpener } from "./PdfView.tsx";
import { TranslatablePdf, type PdfTranslator } from "./PdfTranslation.tsx";
import type { PageLocation, SelectedText, SelectionIntent } from "./selection.ts";
import { useEffect, useState } from "react";
import { MarkdownAnswer } from "./MarkdownAnswer.tsx";
import type { Asset } from "@learningxxx/contracts";
import { SUPPORTED_MEDIA_TYPES } from "./document.ts";
import { RichText } from "./RichText.tsx";
import { AssignmentSubmit } from "./AssignmentSubmit.tsx";

/** https links only; the host hands them to the default browser and never navigates the app window. */
const OpenSource = ({ url, label = "원문 열기" }: { url: string | undefined; label?: string }) =>
  url ? (
    <a className="source-link" href={url} target="_blank" rel="noreferrer">
      {label} ↗
    </a>
  ) : null;

export function Viewer(props: { courseTitle?: string | undefined; separateSubmission?: boolean; entry: Entry | undefined; loadAsset?: AssetLoader; open?: PdfOpener; now: Date; lms?: React.ReactNode;
  /** WBS-072: makes and loads translated copies; absent where the host cannot. */
  translator?: PdfTranslator | undefined;
  onSelectionAction?: ((selection: SelectedText, intent: SelectionIntent) => void) | undefined; location?: PageLocation | undefined;
  onPage?: ((assetId: string, page: number) => void) | undefined;
  onSnapshot?: ((snapshot: PageSnapshot | undefined) => void) | undefined;
  /** WBS-106: shown instead of the hint while nothing is selected (this week's materials and assignments). */
  empty?: React.ReactNode }) {
  const { entry } = props;
  if (!entry) {
    return (
      <>
        <h2>자료</h2>
        {props.empty ?? <p>왼쪽에서 자료를 선택하면 여기에서 열립니다.</p>}
      </>
    );
  }
  const { resource } = entry;
  const url = externalUrl(resource);
  const target = viewTarget(entry);
  return (
    <>
      <div className="viewer-head">
        <h2>{resource.title}</h2>
        {props.lms ? <span className="viewer-lms">{props.lms}</span> : null}
        <OpenSource url={url} />
      </div>
      <p className="meta">
        {resource.source === "manual" ? "직접 추가한 자료" : "LMS 자료"} · 갱신 {formatSeoul(resource.updatedAt)}
        {resource.revision > 1 ? ` · 변경 ${resource.revision - 1}회` : ""}
      </p>
      {target.kind === "pdf" ? <TranslatablePdf key={target.asset.id} assetId={target.asset.id} translator={props.translator} onSelectionAction={props.onSelectionAction} location={props.location} onPage={props.onPage} onSnapshot={props.onSnapshot} loadAsset={props.loadAsset} open={props.open} /> : null}
      {target.kind === "text" ? <TextDocument key={target.asset.id} asset={target.asset} loadAsset={props.loadAsset} /> : null}
      {target.kind === "unsupported" ? (
        <p role="note" className="notice-box">
          {extensionOf(target.asset.originalName)} 형식은 아직 앱에서 열 수 없습니다. 지금은 PDF와 글 파일(md·txt·csv)만 지원합니다.
          {url ? " 원문 열기로 확인하세요." : ""}
        </p>
      ) : null}
      {target.kind === "no_original" ? (
        <p role="note" className="notice-box">이 자료의 원본 파일이 아직 이 Mac에 없습니다. 수집을 다시 실행하거나 원문 열기로 확인하세요.</p>
      ) : null}
      {target.kind === "assignment" && entry.assignment ? <AssignmentDetail courseTitle={props.courseTitle} separateSubmission={!!props.separateSubmission} entry={entry} now={props.now} /> : null}
      {target.kind === "notice" || target.kind === "assignment" ? <>
        {entry.body ? <RichText html={entry.body} /> : <p className="meta">{target.kind === "notice" ? "공지 본문이 아직 없습니다. 자료 수집을 다시 하거나 원문 열기로 확인하세요." : "과제 설명이 없습니다."}</p>}
        <Attachments key={resource.id} assets={entry.assets} url={url} pdf={(asset) => <TranslatablePdf key={asset.id} assetId={asset.id} translator={props.translator} onSelectionAction={props.onSelectionAction} location={props.location} onPage={props.onPage} onSnapshot={props.onSnapshot} loadAsset={props.loadAsset} open={props.open} />} />
      </> : null}
    </>
  );
}

/** A note as text; Markdown is laid out, never run. */
function TextDocument({ asset, loadAsset }: { asset: Asset; loadAsset: AssetLoader | undefined }) {
  const [text, setText] = useState<string | null>();
  useEffect(() => {
    let alive = true;
    void (loadAsset ? loadAsset(asset.id) : Promise.resolve(undefined)).then((bytes) => { if (alive) setText(bytes ? new TextDecoder().decode(bytes) : null); }, () => { if (alive) setText(null); });
    return () => { alive = false; };
  }, [asset.id, loadAsset]);
  if (text === undefined) return <p className="meta" role="status">불러오는 중…</p>;
  if (text === null) return <p role="note" className="notice-box">파일을 불러오지 못했습니다. 다시 선택해 보세요.</p>;
  return asset.mediaType === "text/markdown" ? <article className="knowledge-body"><MarkdownAnswer text={text} /></article> : <pre className="text-document">{text}</pre>;
}

function AssignmentDetail({ entry, now, separateSubmission, courseTitle }: { courseTitle: string | undefined; separateSubmission: boolean; entry: Entry; now: Date }) {
  const due = deadline(entry.assignment!, now);
  const submit = entry.assignment!.submissionUrl;
  return (
    <div className="assignment">
      <p className={`due ${due.status}`}>{due.text}</p>
      {due.note ? <p className="meta">{due.note}</p> : null}
      <OpenSource url={submit?.startsWith("https://") ? submit : undefined} label="LMS 제출 페이지 열기" />
      {/* WBS-058: submitting from the app, always after the student confirms. */}
      {separateSubmission ? null : window.host && entry.resource.source === "lms" ? <AssignmentSubmit courseId={entry.resource.courseId} resourceId={entry.resource.id} courseTitle={courseTitle ?? "과목"} /> : <p>제출은 LMS에서 합니다.</p>}
    </div>
  );
}

/** WBS-067: a notice's attachments; a PDF opens here in the viewer, other formats at the source. */
function Attachments({ assets, url, pdf }: { assets: readonly Asset[]; url: string | undefined; pdf: (asset: Asset) => React.ReactNode }) {
  const [open, setOpen] = useState<string>();
  if (!assets.length) return null;
  const shown = assets.find((a) => a.id === open);
  return <div className="attachments">
    <p className="meta">첨부 {assets.length}개</p>
    <ul>{assets.map((a) => {
      const viewable = SUPPORTED_MEDIA_TYPES.includes(a.mediaType);
      return <li key={a.id}>{viewable
        ? <button aria-pressed={open === a.id} onClick={() => setOpen((o) => (o === a.id ? undefined : a.id))}>{a.originalName}{open === a.id ? " · 닫기" : " · 열기"}</button>
        : <span>{a.originalName} <small className="meta">({extensionOf(a.originalName)} · {url ? "원문 열기로 확인" : "앱에서 열 수 없음"})</small></span>}</li>;
    })}</ul>
    {shown ? pdf(shown) : null}
  </div>;
}
