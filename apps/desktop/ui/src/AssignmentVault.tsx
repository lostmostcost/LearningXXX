import { MarkdownAnswer } from "./MarkdownAnswer.tsx";
import { useCallback, useEffect, useState } from "react";
import type { AssignmentFileRole, AssignmentFileView, AssignmentFolderView, IpcResponse } from "@learningxxx/contracts";
import { invoke } from "./host-api.ts";
import { Details } from "./Details.tsx";
import { ConfirmDialog } from "./ConfirmDialog.tsx";
import { formatSeoul } from "./library.ts";
import { sizeText } from "./AddMaterials.tsx";

const ROLE_LABEL: Record<AssignmentFileRole, string> = {
  reference: "참고·자료",
  draft: "AI 초안",
  submission: "제출물",
};
const ORIGIN_LABEL: Record<AssignmentFileView["origin"], string> = {
  student: "직접 추가",
  ai_draft: "AI 초안",
  ai_slides: "발표 초안",
  lms_submission: "LMS 제출물",
  app_submission: "앱 제출물",
  drive_import: "Drive에서 추가",
  drive_edit: "Drive에서 수정",
};
const ROLES: readonly AssignmentFileRole[] = ["reference", "draft", "submission"];
const PREVIEWABLE_TEXT = /\.(md|txt|csv|tsv|json|py|sql|c|cpp|h|java|js|ts|tsx|jsx|html|htm|css|xml|yaml|yml|sh|tex|r|log|ipynb)$/i;

type ChoosePlan = IpcResponse<"assignment.chooseFiles">;
interface ImportChoice {
  include: boolean;
  folderId: string;
  role: AssignmentFileRole;
  title: string;
}

export function useAssignmentVault(courseId: string | undefined) {
  const [data, setData] = useState<{ courseId: string; folders: AssignmentFolderView[]; files: AssignmentFileView[] }>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [tick, setTick] = useState(0);

  const reload = useCallback(() => setTick((n) => n + 1), []);

  useEffect(() => {
    let alive = true;
    if (!courseId) {
      setData(undefined);
      setError("");
      setLoading(false);
      return;
    }
    setLoading(true);
    void invoke("assignment.files", { courseId })
      .then((r) => {
        if (!alive) return;
        if (r.ok) {
          setData({ courseId, folders: r.data.folders, files: r.data.files });
          setError("");
        } else {
          setError(r.error.message);
        }
      })
      .catch(() => {
        if (alive) setError("과제 디렉토리를 불러오지 못했습니다.");
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => { alive = false; };
  }, [courseId, tick]);

  const active = data && data.courseId === courseId ? data : undefined;
  return {
    folders: active?.folders ?? [],
    files: active?.files ?? [],
    loading,
    error,
    reload,
  };
}

/** Sidebar strip inside `내 과목 → 과제`: course-wide overview + custom assignment folders. */
export function AssignmentVaultSidebar({
  courseId,
  folders,
  totalFiles,
  activeView,
  onSelectAll,
  onSelectFolder,
  onCreated,
}: {
  courseId: string;
  folders: readonly AssignmentFolderView[];
  totalFiles: number;
  activeView: { kind: "all" } | { kind: "custom"; folderId: string } | undefined;
  onSelectAll: () => void;
  onSelectFolder: (folderId: string) => void;
  onCreated: (folderId: string) => void;
}) {
  const [creating, setCreating] = useState(false);
  const [title, setTitle] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const customFolders = folders.filter((f) => f.kind === "custom");

  const create = async () => {
    const trimmed = title.trim();
    if (!trimmed || busy) return;
    setBusy(true);
    setError("");
    const r = await invoke("assignment.createFolder", { courseId, title: trimmed });
    setBusy(false);
    if (!r.ok) { setError(r.error.message); return; }
    setTitle("");
    setCreating(false);
    onCreated(r.data.folder.id);
  };

  return (
    <div className="vault-sidebar">
      <div className="vault-sidebar-actions">
        <button
          className="task-open vault-all-btn"
          aria-pressed={activeView?.kind === "all"}
          onClick={onSelectAll}
        >
          과목 과제 파일함 <small className="meta">({totalFiles}개)</small>
        </button>
        <button
          type="button"
          className="link-button"
          aria-expanded={creating}
          onClick={() => { setCreating((v) => !v); setError(""); }}
        >
          {creating ? "닫기" : "+ 새 과제 폴더"}
        </button>
      </div>
      {creating ? (
        <form
          className="vault-new-folder"
          onSubmit={(e) => { e.preventDefault(); void create(); }}
        >
          <input
            aria-label="새 과제 폴더 이름"
            placeholder="예: 2조 발표 · 팀 프로젝트"
            value={title}
            maxLength={200}
            onChange={(e) => setTitle(e.target.value)}
          />
          <button type="submit" disabled={busy || !title.trim()}>
            {busy ? "만드는 중…" : "만들기"}
          </button>
          {error ? <p className="chat-error" role="alert">{error}</p> : null}
        </form>
      ) : null}
      {customFolders.length ? (
        <div className="vault-custom-list">
          <p className="task-group">직접 만든 과제 폴더</p>
          <ul>
            {customFolders.map((f) => (
              <li key={f.id} className="task-row">
                <button
                  className="task-open"
                  aria-pressed={activeView?.kind === "custom" && activeView.folderId === f.id}
                  onClick={() => onSelectFolder(f.id)}
                >
                  {f.title}
                </button>
                <small className="meta">
                  파일 {f.fileCount}개
                  {f.submissionCount ? ` · 제출물 ${f.submissionCount}` : ""}
                </small>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}

/**
 * Assignment directory panel: works both for a single assignment folder (LMS or custom)
 * and for the course-wide overview (`folderId === undefined`).
 */
export function AssignmentVaultPanel({
  courseId,
  folderId,
  folders,
  files,
  loading,
  error,
  onReload,
  onChanged,
  onSubmitFile,
  onSelectFolder,
  onFolderDeleted,
}: {
  courseId: string;
  folderId?: string | undefined;
  folders: readonly AssignmentFolderView[];
  files: readonly AssignmentFileView[];
  loading: boolean;
  error: string;
  onReload: () => void;
  onChanged?: (() => void) | undefined;
  onSubmitFile?: ((file: AssignmentFileView) => void) | undefined;
  onSelectFolder?: ((folderId: string) => void) | undefined;
  onFolderDeleted?: (() => void) | undefined;
}) {
  const currentFolder = folderId ? folders.find((f) => f.id === folderId) : undefined;
  const scopedFiles = folderId ? files.filter((f) => f.folderId === folderId) : files;
  const [roleFilter, setRoleFilter] = useState<"all" | AssignmentFileRole>("all");
  const [busy, setBusy] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [notice, setNotice] = useState("");
  const [plan, setPlan] = useState<ChoosePlan>();
  const [choices, setChoices] = useState<Record<string, ImportChoice>>({});
  const [batchRole, setBatchRole] = useState<AssignmentFileRole>("reference");
  const [batchFolderId, setBatchFolderId] = useState<string>("");
  const [preview, setPreview] = useState<{ fileId: string; title: string; text: string }>();
  const [renaming, setRenaming] = useState(false);
  const [renameTitle, setRenameTitle] = useState("");
  const [confirmDeleteFolder, setConfirmDeleteFolder] = useState(false);
  const [confirmRemoveFile, setConfirmRemoveFile] = useState<AssignmentFileView>();

  useEffect(() => {
    setPlan(undefined);
    setChoices({});
    setPreview(undefined);
    setNotice("");
    setRenaming(false);
    setConfirmDeleteFolder(false);
    setConfirmRemoveFile(undefined);
  }, [courseId, folderId]);

  const defaultFolderId = folderId ?? folders[0]?.id ?? "";

  const startChoose = async (mode: "files" | "folder") => {
    if (busy) return;
    if (!folders.length) {
      setNotice("먼저 과제 폴더를 하나 만들거나 LMS 과제를 수집해 주세요.");
      return;
    }
    setBusy(true);
    setNotice("");
    try {
      const r = await invoke("assignment.chooseFiles", { mode });
      if (!r.ok) { setNotice(r.error.message); return; }
      if (!r.data.files.length) { setNotice("선택한 위치에 가져올 수 있는 파일이 없습니다."); return; }
      const targetFolder = defaultFolderId;
      setBatchFolderId(targetFolder);
      setBatchRole("reference");
      setPlan(r.data);
      setChoices(
        Object.fromEntries(
          r.data.files
            .filter((f) => !f.problem)
            .map((f) => [f.id, { include: true, folderId: targetFolder, role: "reference" as AssignmentFileRole, title: f.name }]),
        ),
      );
    } catch {
      setNotice("파일을 고르지 못했습니다. 다시 시도해 주세요.");
    } finally {
      setBusy(false);
    }
  };

  const commitImport = async () => {
    if (!plan?.planId || busy) return;
    const items = Object.entries(choices)
      .filter(([, c]) => c.include && c.folderId)
      .map(([id, c]) => ({ id, folderId: c.folderId, role: c.role, title: c.title }));
    if (!items.length) return;
    setBusy(true);
    setNotice("");
    try {
      const r = await invoke("assignment.importFiles", { planId: plan.planId, courseId, items });
      if (!r.ok) { setNotice(r.error.message); return; }
      const parts = [`${r.data.added}개를 가져왔습니다.`];
      if (r.data.skipped) parts.push(`이미 같은 파일 ${r.data.skipped}개는 건너뛰었습니다.`);
      if (r.data.failed.length) parts.push(`실패 ${r.data.failed.length}개: ${r.data.failed.map((f) => f.message).join(" / ")}`);
      setNotice(parts.join(" "));
      setPlan(undefined);
      setChoices({});
      onReload();
      onChanged?.();
    } catch {
      setNotice("파일을 가져오지 못했습니다. 다시 시도해 주세요.");
    } finally {
      setBusy(false);
    }
  };

  const syncLmsSubmissions = async () => {
    if (syncing) return;
    setSyncing(true);
    setNotice("");
    try {
      const r = await invoke("assignment.syncSubmissions", { courseId });
      if (!r.ok) { setNotice(r.error.message); return; }
      const msg = r.data.downloaded
        ? `LMS 제출물 ${r.data.downloaded}개를 새로 받아 보관했습니다.`
        : `LMS 과제 ${r.data.checked}개를 확인했습니다. 새로 받을 제출물이 없습니다.`;
      setNotice(r.data.errors.length ? `${msg} (${r.data.errors.join(" / ")})` : msg);
      if (r.data.downloaded) {
        onReload();
        onChanged?.();
      }
    } catch {
      setNotice("LMS 제출물을 확인하지 못했습니다. 학교 로그인 상태를 확인하세요.");
    } finally {
      setSyncing(false);
    }
  };

  const openFile = async (file: AssignmentFileView, how: "open" | "reveal") => {
    const r = await invoke("assignment.openFile", { courseId, fileId: file.id, how });
    if (!r.ok) setNotice(r.error.message);
  };

  const togglePreview = async (file: AssignmentFileView) => {
    if (preview?.fileId === file.id) { setPreview(undefined); return; }
    const r = await invoke("assignment.readFile", { courseId, fileId: file.id });
    if (!r.ok) { setNotice(r.error.message); return; }
    const text = new TextDecoder("utf-8", { fatal: false }).decode(r.data.bytes);
    setPreview({ fileId: file.id, title: file.title, text: text.slice(0, 100_000) });
  };

  const updateFile = async (file: AssignmentFileView, change: { folderId?: string; role?: AssignmentFileRole; remove?: boolean }) => {
    setBusy(true);
    setNotice("");
    const r = await invoke("assignment.changeFile", { courseId, fileId: file.id, ...change });
    setBusy(false);
    if (!r.ok) { setNotice(r.error.message); return; }
    if (change.remove && preview?.fileId === file.id) setPreview(undefined);
    setConfirmRemoveFile(undefined);
    onReload();
    onChanged?.();
  };

  const submitRename = async () => {
    if (!currentFolder || !renameTitle.trim() || busy) return;
    setBusy(true);
    const r = await invoke("assignment.renameFolder", { courseId, folderId: currentFolder.id, title: renameTitle.trim() });
    setBusy(false);
    if (!r.ok) { setNotice(r.error.message); return; }
    setRenaming(false);
    onReload();
  };

  const removeCustomFolder = async () => {
    if (!currentFolder || busy) return;
    setBusy(true);
    const r = await invoke("assignment.deleteFolder", { courseId, folderId: currentFolder.id });
    setBusy(false);
    setConfirmDeleteFolder(false);
    if (!r.ok) { setNotice(r.error.message); return; }
    onReload();
    onFolderDeleted?.();
  };

  const applyBatch = (next: { folderId?: string; role?: AssignmentFileRole }) => {
    setChoices((prev) =>
      Object.fromEntries(
        Object.entries(prev).map(([id, c]) => [id, { ...c, ...(next.folderId ? { folderId: next.folderId } : {}), ...(next.role ? { role: next.role } : {}) }]),
      ),
    );
  };

  const folderNameOf = (id: string) => folders.find((f) => f.id === id)?.title ?? "과제";
  const visibleRoles = roleFilter === "all" ? ROLES : [roleFilter];
  const selectedImportCount = Object.values(choices).filter((c) => c.include).length;

  return (
    <section className="assignment-vault" aria-label={currentFolder ? `${currentFolder.title} 과제 파일함` : "과목 전체 과제 파일함"}>
      <div className="vault-head">
        <div>
          <h2>{currentFolder ? currentFolder.title : "과목 전체 과제 파일함"}</h2>
          <p className="meta">
            {currentFolder
              ? `${currentFolder.kind === "lms" ? "LMS 과제" : "직접 만든 과제 폴더"} · 참고·자료 ${currentFolder.referenceCount} · AI 초안 ${currentFolder.draftCount} · 제출물 ${currentFolder.submissionCount}`
              : `과제 폴더 ${folders.length}개 · 전체 파일 ${files.length}개 · 구글 드라이브 '과제/' 폴더와 양방향 동기화`}
          </p>
        </div>
        <div className="vault-actions">
          <button className="primary-action" disabled={busy || !folders.length} onClick={() => void startChoose("files")}>
            파일 추가
          </button>
          <button disabled={busy || !folders.length} onClick={() => void startChoose("folder")}>
            기존 폴더 가져오기
          </button>
          <button disabled={syncing} onClick={() => void syncLmsSubmissions()}>
            {syncing ? "제출물 확인 중…" : "LMS 제출물 불러오기"}
          </button>
          {currentFolder?.kind === "custom" ? (
            <>
              <button
                disabled={busy}
                onClick={() => { setRenameTitle(currentFolder.title); setRenaming((v) => !v); }}
              >
                폴더 이름 바꾸기
              </button>
              <button disabled={busy} onClick={() => setConfirmDeleteFolder(true)}>
                폴더 삭제
              </button>
            </>
          ) : null}
        </div>
      </div>

      {renaming && currentFolder?.kind === "custom" ? (
        <form className="vault-rename-form" onSubmit={(e) => { e.preventDefault(); void submitRename(); }}>
          <input aria-label="새 과제 폴더 이름" value={renameTitle} maxLength={200} onChange={(e) => setRenameTitle(e.target.value)} />
          <button type="submit" disabled={busy || !renameTitle.trim()}>저장</button>
          <button type="button" onClick={() => setRenaming(false)}>취소</button>
        </form>
      ) : null}

      {error ? <p className="chat-error" role="alert">{error}</p> : null}
      {notice ? <p className="meta" role="status">{notice}</p> : null}
      {loading && !scopedFiles.length ? <p className="meta">과제 파일을 불러오는 중…</p> : null}

      {plan ? (
        <div className="vault-import-box" aria-label="가져올 과제 파일 확인">
          <h3>가져올 파일 확인 ({selectedImportCount}개 선택)</h3>
          <p className="meta">선택한 파일은 앱의 과제 디렉토리에 사본으로 저장되며 원본 폴더는 바뀌지 않습니다.</p>
          <div className="vault-batch-bar">
            <label>
              일괄 폴더
              <select
                aria-label="일괄 저장 과제 폴더"
                value={batchFolderId}
                onChange={(e) => { setBatchFolderId(e.target.value); applyBatch({ folderId: e.target.value }); }}
              >
                {folders.map((f) => <option key={f.id} value={f.id}>{f.title}</option>)}
              </select>
            </label>
            <label>
              일괄 분류
              <select
                aria-label="일괄 파일 분류"
                value={batchRole}
                onChange={(e) => { const r = e.target.value as AssignmentFileRole; setBatchRole(r); applyBatch({ role: r }); }}
              >
                {ROLES.map((r) => <option key={r} value={r}>{ROLE_LABEL[r]}</option>)}
              </select>
            </label>
          </div>
          <ul className="vault-import-list">
            {plan.files.map((f) => {
              const choice = choices[f.id];
              return (
                <li key={f.id}>
                  {f.problem || !choice ? (
                    <span className="meta">{f.relativePath} — {f.problem}</span>
                  ) : (
                    <>
                      <label>
                        <input
                          type="checkbox"
                          checked={choice.include}
                          onChange={(e) => setChoices((prev) => ({ ...prev, [f.id]: { ...prev[f.id]!, include: e.target.checked } }))}
                        />
                        <strong>{f.relativePath}</strong> <small className="meta">({sizeText(f.bytes)})</small>
                      </label>
                      <span className="vault-import-controls">
                        <select
                          aria-label={`${f.name} 과제 폴더`}
                          value={choice.folderId}
                          onChange={(e) => setChoices((prev) => ({ ...prev, [f.id]: { ...prev[f.id]!, folderId: e.target.value } }))}
                        >
                          {folders.map((folder) => <option key={folder.id} value={folder.id}>{folder.title}</option>)}
                        </select>
                        <select
                          aria-label={`${f.name} 분류`}
                          value={choice.role}
                          onChange={(e) => setChoices((prev) => ({ ...prev, [f.id]: { ...prev[f.id]!, role: e.target.value as AssignmentFileRole } }))}
                        >
                          {ROLES.map((r) => <option key={r} value={r}>{ROLE_LABEL[r]}</option>)}
                        </select>
                      </span>
                    </>
                  )}
                </li>
              );
            })}
          </ul>
          <div className="vault-actions">
            <button className="primary-action" disabled={busy || !selectedImportCount} onClick={() => void commitImport()}>
              {busy ? "가져오는 중…" : `선택한 파일 ${selectedImportCount}개 가져오기`}
            </button>
            <button disabled={busy} onClick={() => { setPlan(undefined); setChoices({}); }}>취소</button>
          </div>
        </div>
      ) : null}

      <div className="vault-role-filter" role="group" aria-label="파일 분류 필터">
        <button aria-pressed={roleFilter === "all"} onClick={() => setRoleFilter("all")}>전체 ({scopedFiles.length})</button>
        {ROLES.map((r) => (
          <button key={r} aria-pressed={roleFilter === r} onClick={() => setRoleFilter(r)}>
            {ROLE_LABEL[r]} ({scopedFiles.filter((f) => f.role === r).length})
          </button>
        ))}
      </div>

      {visibleRoles.map((role) => {
        const list = scopedFiles.filter((f) => f.role === role);
        return (
          <div key={role} className="vault-role-group">
            <h3>{ROLE_LABEL[role]} <small className="meta">({list.length})</small></h3>
            {list.length ? (
              <ul className="vault-file-list">
                {list.map((file) => (
                  <li key={file.id} className={`vault-file-row${file.archived ? " is-archived" : ""}`}>
                    <div className="vault-file-info">
                      <strong>{file.title}</strong>
                      <small className="meta">
                        {!folderId ? (
                          <>
                            <button type="button" className="link-button" onClick={() => onSelectFolder?.(file.folderId)}>
                              {folderNameOf(file.folderId)}
                            </button>
                            {" · "}
                          </>
                        ) : null}
                        {file.name !== file.title ? `${file.name} · ` : ""}
                        {sizeText(file.bytes)} · {ORIGIN_LABEL[file.origin]}
                        {file.attempt ? ` · ${file.attempt}차 제출` : ""}
                        {file.archived ? " · 이전 제출" : ""}
                        {file.submittedAt ? ` · ${formatSeoul(file.submittedAt)}` : ` · ${formatSeoul(file.updatedAt)}`}
                      </small>
                    </div>
                    <div className="vault-file-actions">
                      {PREVIEWABLE_TEXT.test(file.name) ? (
                        <button type="button" onClick={() => void togglePreview(file)}>
                          {preview?.fileId === file.id ? "미리보기 닫기" : "미리보기"}
                        </button>
                      ) : null}
                      <button type="button" onClick={() => void openFile(file, "open")}>열기</button>
                      <button type="button" onClick={() => void openFile(file, "reveal")}>Finder</button>
                      {onSubmitFile && role !== "submission" ? (
                        <button type="button" onClick={() => onSubmitFile(file)}>
                          이 파일로 제출
                        </button>
                      ) : null}
                      <Details title="정리">
                        <div className="vault-file-manage">
                          <label>
                            분류
                            <select
                              aria-label={`${file.title} 분류 변경`}
                              value={file.role}
                              disabled={busy}
                              onChange={(e) => void updateFile(file, { role: e.target.value as AssignmentFileRole })}
                            >
                              {ROLES.map((r) => <option key={r} value={r}>{ROLE_LABEL[r]}</option>)}
                            </select>
                          </label>
                          <label>
                            과제 폴더
                            <select
                              aria-label={`${file.title} 과제 폴더 변경`}
                              value={file.folderId}
                              disabled={busy}
                              onChange={(e) => void updateFile(file, { folderId: e.target.value })}
                            >
                              {folders.map((folder) => <option key={folder.id} value={folder.id}>{folder.title}</option>)}
                            </select>
                          </label>
                          <button type="button" disabled={busy} onClick={() => setConfirmRemoveFile(file)}>
                            목록에서 빼기
                          </button>
                        </div>
                      </Details>
                    </div>
                    {preview?.fileId === file.id ? (
                      <div className="vault-preview" aria-label={`${preview.title} 텍스트 미리보기`}>
                        <div className="vault-preview-head">
                          <strong>{preview.title}</strong>
                          <button type="button" onClick={() => setPreview(undefined)}>닫기</button>
                        </div>
                        {/\.md$/i.test(file.name) ? <MarkdownAnswer text={preview.text} /> : <pre>{preview.text}</pre>}
                      </div>
                    ) : null}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="meta">
                {role === "reference"
                  ? "아직 참고·자료가 없습니다. 파일 추가나 기존 폴더 가져오기로 모아 두면 Claude Code가 과제를 도울 때 함께 읽습니다."
                  : role === "draft"
                    ? "아직 AI 초안이 없습니다. Claude Code에서 과제를 함께 하고 저장하면 이곳에 들어옵니다."
                    : "아직 보관된 제출물이 없습니다. LMS 제출물 불러오기 또는 앱에서 제출하면 최종 제출물이 여기에 보관됩니다."}
              </p>
            )}
          </div>
        );
      })}

      <ConfirmDialog
        open={confirmDeleteFolder}
        title="과제 폴더 삭제"
        approve="폴더 삭제"
        busy={busy}
        onCancel={() => setConfirmDeleteFolder(false)}
        onApprove={() => void removeCustomFolder()}
      >
        <p><strong>{currentFolder?.title}</strong> 폴더와 목록의 파일 {currentFolder?.fileCount ?? 0}개를 과제 디렉토리에서 뺍니다.</p>
        <p>내 Mac의 원래 원본 파일은 삭제되지 않으며, 연결된 구글 드라이브에서는 휴지통으로 옮겨집니다.</p>
      </ConfirmDialog>

      <ConfirmDialog
        open={!!confirmRemoveFile}
        title="과제 파일 빼기"
        approve="목록에서 빼기"
        busy={busy}
        onCancel={() => setConfirmRemoveFile(undefined)}
        onApprove={() => confirmRemoveFile && void updateFile(confirmRemoveFile, { remove: true })}
      >
        <p><strong>{confirmRemoveFile?.title}</strong>을(를) 이 과제 파일함에서 뺍니다.</p>
        <p>원래 파일은 삭제되지 않으며, LMS 제출 기록에도 영향을 주지 않습니다.</p>
      </ConfirmDialog>
    </section>
  );
}
