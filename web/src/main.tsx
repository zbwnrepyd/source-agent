import { StrictMode, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import type { WorkspaceSource } from "../../src/contracts/workspace.ts";
import { routes, useResource } from "./api.ts";
import { ArticleDirectory, ArticleSource } from "./article-sources.tsx";
import { Empty, QueryStatus } from "./components.tsx";
import { Sources } from "./sources.tsx";
import { Materials } from "./materials.tsx";
import { Decisions } from "./decisions.tsx";
import "./styles.css";

const settings = {
  settings: { title: "管理信源", subtitle: "从目录添加信源，预览可采内容，设置自动采集。" },
  materials: { title: "素材库", subtitle: "检索已采集的材料，标注可回溯的决策证据。" },
  decisions: { title: "决策档案", subtitle: "将不同材料的证据串联起来，记录决策、背景与结果。" },
} as const;
type SettingsPage = keyof typeof settings;
type Page = { type: "sources" } | { type: "source"; key: string } | { type: SettingsPage };

function currentPage(): Page {
  const hash = window.location.hash.slice(1);
  if (hash.startsWith("source/")) {
    try { return { type: "source", key: decodeURIComponent(hash.slice("source/".length)) }; }
    catch { return { type: "source", key: "" }; }
  }
  return { type: Object.hasOwn(settings, hash) ? hash as SettingsPage : "sources" };
}

function Workspace() {
  const [page, setPage] = useState(currentPage);
  const [materialSource, setMaterialSource] = useState("");
  const main = useRef<HTMLElement>(null);
  const sources = useResource<WorkspaceSource[]>(routes.sources);
  const { reload: reloadSources } = sources;
  const previousPageType = useRef(page.type);
  useEffect(() => {
    function handleHash() {
      const next = currentPage();
      if (previousPageType.current === "source" && next.type === "sources") reloadSources();
      previousPageType.current = next.type;
      setPage(next);
      main.current?.focus({ preventScroll: true });
      window.scrollTo(0, 0);
    }
    window.addEventListener("hashchange", handleHash);
    return () => window.removeEventListener("hashchange", handleHash);
  }, [reloadSources]);
  const selectedSource = page.type === "source" ? sources.value?.find((source) => source.key === page.key) : undefined;
  const reading = page.type === "sources" || page.type === "source";

  function openMaterials(sourceId: string) {
    setMaterialSource(sourceId);
    window.location.hash = "materials";
  }

  return <div className="workspace">
    <a className="skip-link" href="#main-content" onClick={(event) => { event.preventDefault(); main.current?.focus(); }}>跳转到内容</a>
    <aside className="sidebar">
      <a className="brand" href="#sources"><span className="brand-mark" aria-hidden="true"/><strong>鳄鱼信息台</strong></a>
      <nav className="navigation" aria-label="主导航">
        <a href="#sources" aria-current={reading ? "page" : undefined}><span className="nav-symbol symbol-sources" aria-hidden="true"/>信源目录</a>
        <a href="#settings" className="manage-link" aria-current={!reading ? "page" : undefined}>管理信源</a>
      </nav>
    </aside>
    <main id="main-content" ref={main} tabIndex={-1} className={`main-panel${reading ? " reading-panel" : ""}`}>
      {page.type === "sources" && <ArticleDirectory query={sources} />}
      {page.type === "source" && (selectedSource ? <ArticleSource key={selectedSource.key} source={selectedSource} /> : <>
        <a className="reader-back" href="#sources">← 返回信源目录</a>
        <QueryStatus loading={sources.loading} error={sources.error} reload={sources.reload} />
        {sources.value && !sources.loading && <Empty>找不到这个信源。</Empty>}
      </>)}
      {page.type !== "sources" && page.type !== "source" && <>
        <header className="page-heading"><h1>{settings[page.type].title}</h1><p>{settings[page.type].subtitle}</p></header>
        <nav className="settings-nav" aria-label="管理工具">
          {(Object.keys(settings) as SettingsPage[]).map((key) => <a key={key} href={`#${key}`} aria-current={page.type === key ? "page" : undefined} onClick={() => { if (key === "materials") setMaterialSource(""); }}>{settings[key].title}</a>)}
        </nav>
        {page.type === "settings" && <Sources query={sources} onMaterials={openMaterials} />}
        {page.type === "materials" && <Materials sources={sources.value ?? []} sourceId={materialSource} onSource={setMaterialSource} />}
        {page.type === "decisions" && <Decisions sources={sources.value ?? []} />}
      </>}
    </main>
  </div>;
}

createRoot(document.getElementById("root")!).render(<StrictMode><Workspace /></StrictMode>);
