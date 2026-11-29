import {useEffect,useRef,useState,type ReactNode} from 'react';
import {useTheme} from './theme/useTheme';
import {THEME_META, THEMES, type ThemeId} from './theme/themes';
import {
  Archive, ArrowDown, ArrowRight, ArrowUp, BookOpen, Check, CheckCircle2,
  ChevronDown, Clapperboard, MoreHorizontal, Clock3, Copy, Feather, Film, FolderOpen, FolderInput, HardDriveDownload, Home, Image as ImageIcon, Info,
  Landmark, Layers3, LayoutGrid, ListOrdered, Mic2, MonitorPlay, Music2, NotebookPen, Palette,
  PenLine, Plus, RotateCcw, ScrollText, Search, Settings2, ShieldAlert, Sparkles, Trash2, Upload,
  WandSparkles, X
} from 'lucide-react';
import {BRAND} from '../shared/brand';
import brandLogoGomo from './assets/brand-logo-gomo.svg?url';
import brandLogoNuni from './assets/brand-logo-nuni.svg?url';
const brandLogo=BRAND.id==='gomo'?brandLogoGomo:brandLogoNuni;
import {AUDIENCES,GENRES,NEW_DRAFT_BRIEF,STAGE_ORDER,UNTITLED,buildTimeline,clipsFromScenes,isEmptyDraft,mediaEpoch,readyForHandoff,stageComplete,withSceneEffects} from '../shared/workflow';
import {TRANSITION_LABEL,TRANSITION_TYPES,describeShots,type TransitionType} from '../shared/effects';
import {EffectsEditor,EffectsSummary} from './components/EffectsEditor';
import {AI_STAGES,ERROR_GUIDE,PHASE_LABEL,STAGE_META,getProjectBgmPrompt,guideFor,isAIStage,makeImageGenerationPrompt,makeMusicGenerationPrompt,makeVideoGenerationPrompt,phaseView} from '../shared/gemini-analysis';
import {findSceneReferenceImage} from '../shared/reference-image';
import type {AIStage,Brief,Genre,MediaAsset,ProjectSummary,Scene,Stage,StudioProject,EditClip,GeminiJobRecord} from '../shared/types';
import {useStudio} from './hooks/useStudio';
import {useMediaBatch} from './hooks/useMediaBatch';
import {BATCH_KIND_LABEL,describeBatch,planMediaBatch} from '../shared/media-batch';
import {AIDock,type AINavTarget} from './components/AIDialog';
import {type ApprovedOriginalPayload} from './components/OriginalSourcePanel';
import {RIGHTS_STATUS_META} from '../shared/copyright';
import {approveOriginalInProject} from '../shared/original-versioning';
import {applyBriefAutosave} from '../shared/brief-edit';
import {notifiedError} from '../shared/brief-autosave';
import {STEP_TITLES,TOTAL_STEPS,completedSteps,stepGuide} from '../shared/step-guide';
import {Button,Card,Empty,Field,IconButton,Tag} from './components/UI';
import {ActionBar,DocHeader,SAVE_LABEL,StepLayout,type SaveState} from './components/Shell';
import {ProjectPropsPanel} from './components/ProjectPanel';
import {BriefPage,type BriefFlush} from './pages/BriefPage';

const EMPTY_STAGE_JOBS:Record<AIStage,GeminiJobRecord|null>={analysis:null,storyboard:null,prompt:null,editplan:null};
const STAGE_DONE_FLASH:Record<AIStage,string>={
  analysis:'Gemini 기획 분석 결과를 검사하고 작품에 저장했습니다. 화풍과 연출안을 선택하세요.',
  storyboard:'Gemini 장면 구성 결과를 검사하고 스토리보드에 저장했습니다.',
  prompt:'Gemini 생성 프롬프트를 검사하고 장면별로 저장했습니다.',
  editplan:'Gemini 최종 편집 구성을 검사하고 편집안에 저장했습니다.'
};
const stageHasResult=(p:StudioProject,st:AIStage)=>st==='analysis'?!!p.analysis:st==='storyboard'?p.scenes.length>0:st==='prompt'?p.scenes.some(s=>!!s.imagePrompt||!!s.videoPrompt):p.assembly.clips.length>0;

/** 「다음」으로 넘어갈 때 비어 있으면 바로 시작하는 AI 단계 */
const AUTO_START_NEXT:Partial<Record<Stage,{stage:AIStage,label:string,hint:string,empty:(p:StudioProject)=>boolean}>>={
  storyboard:{stage:'storyboard',label:'AI 장면 구성 시작',hint:'스토리보드로 넘어가 Gemini 장면 구성을 바로 시작해요',empty:p=>!p.scenes.length},
  prompt:{stage:'prompt',label:'AI 프롬프트 생성 시작',hint:'생성 프롬프트로 넘어가 Gemini 프롬프트 생성을 바로 시작해요',empty:p=>!p.scenes.some(s=>!!s.imagePrompt||!!s.videoPrompt)}
};
type View = 'home'|'projects'|'brief'|'analysis'|'storyboard'|'prompt'|'media'|'assembly'|'handoff'|'settings';
const STEP_VIEWS:Stage[]=['brief','analysis','storyboard','prompt','media','assembly','handoff'];
const isStepView=(v:View):v is Stage=>(STEP_VIEWS as string[]).includes(v);
const iconFor:Record<string,typeof Home>={home:Home,projects:Layers3,brief:BookOpen,analysis:Sparkles,storyboard:LayoutGrid,prompt:WandSparkles,media:ImageIcon,assembly:Clapperboard,handoff:HardDriveDownload,settings:Settings2};
const STAGE_HINTS:Record<Stage,string>={
  brief:'원문을 찾아 채우거나 직접 입력해 제작 기준 원문을 정합니다.',
  analysis:'작품의 분위기와 시각적 방향을 정합니다. 원하는 화풍과 연출안을 직접 선택하세요.',
  storyboard:'장면별 원문과 시각 연출을 구성하고, 개별 장면을 수정할 수 있습니다.',
  prompt:'이미지와 동영상 생성 지시문을 장면별로 관리합니다. 내용은 직접 수정할 수도 있습니다.',
  media:'장면별 이미지·동영상과 배경음악을 Gemini로 만들거나 파일을 가져와 연결합니다.',
  assembly:'미디어 배치, 재생 시간, 전환과 자막을 설계합니다. 녹음은 고모 편집실에서 합니다.',
  handoff:'미디어·기획·편집안이 들어 있는 제작 패키지를 고모 편집실로 내보냅니다.'
};
const GENRE_TILES:{genre:Genre,icon:typeof Home,desc:string}[]=[
  {genre:'poetry',icon:Feather,desc:'시 한 편을 낭독 영상으로'},
  {genre:'bible',icon:BookOpen,desc:'성경 범위를 골라 바로 본문 채우기'},
  {genre:'essay',icon:NotebookPen,desc:'에세이·수필'},
  {genre:'novel',icon:ScrollText,desc:'소설의 한 장면'},
  {genre:'classic',icon:Landmark,desc:'고전 작품'}
];
const PANEL_KEYS={brief:'creator-props-panel-brief',steps:'creator-props-panel-steps'} as const;
const readPanel=(k:string,def:boolean)=>{try{const v=localStorage.getItem(k);return v===null?def:v==='open';}catch{return def;}};
const formatDate=(d:string)=>new Date(d).toLocaleDateString('ko-KR',{month:'short',day:'numeric'});
const formatTime=(d:string)=>new Date(d).toLocaleTimeString('ko-KR',{hour:'2-digit',minute:'2-digit'});
const fileSize=(n:number)=>n<1024*1024?`${(n/1024).toFixed(0)} KB`:`${(n/1024/1024).toFixed(1)} MB`;
const mediaUrl=(p:StudioProject,a:MediaAsset)=>`gomo-asset://media/${p.id}/${a.id}`;
const sceneAsset=(p:StudioProject,s:Scene)=>p.assets.find(a=>a.id===s.assetId);
function BrandIcon({size=34}:{size?:number}){return <div className="brand-icon" style={{width:size,height:size}} aria-hidden="true"><img src={brandLogo} alt="" width={size} height={size}/></div>;}
function Photo({project,asset}:{project:StudioProject,asset?:MediaAsset}){
  if(!asset)return <div className="media-placeholder"><ImageIcon size={23}/><span>미디어 미연결</span></div>;
  if(asset.kind==='image')return <img className="media-image" src={mediaUrl(project,asset)} alt={asset.name}/>;
  if(asset.kind==='video')return <video className="media-image" src={mediaUrl(project,asset)} controls preload="metadata"/>;
  return <div className="media-placeholder audio-placeholder"><Music2 size={27}/><span>오디오 파일</span></div>;
}
/** 스토리보드 카드 안에서 바로 고치는 장면 편집 (팝업 없음) */
function SceneEditor({scene,index,isNew,onCancel,onSave}:{scene:Scene,index:number,isNew:boolean,onCancel:()=>void,onSave:(s:Scene)=>void}){
  const [draft,setDraft]=useState(scene);const update=<K extends keyof Scene>(k:K,v:Scene[K])=>setDraft(old=>({...old,[k]:v}));
  const firstRef=useRef<HTMLInputElement>(null);useEffect(()=>{firstRef.current?.focus();firstRef.current?.select();},[]);
  return <div className="scene-editor" onKeyDown={e=>{if(e.key==='Escape')onCancel();}}>
    <div className="form-row"><Field label="장면 제목"><input ref={firstRef} value={draft.title} onChange={e=>update('title',e.target.value)}/></Field><Field label="권장 유형"><select value={draft.kind} onChange={e=>update('kind',e.target.value as Scene['kind'])}><option value="image">이미지</option><option value="video">동영상</option></select></Field></div>
    <Field label="예상 재생 시간 (초)"><input type="number" min={2} max={300} value={draft.durationSec} onChange={e=>update('durationSec',Math.max(2,Number(e.target.value)||2))}/></Field>
    <Field label="낭독 원문"><textarea rows={3} value={draft.narration} onChange={e=>update('narration',e.target.value)} placeholder="이 장면에서 읽을 원문"/></Field>
    <Field label="장면 묘사"><textarea rows={3} value={draft.visual} onChange={e=>update('visual',e.target.value)} placeholder="화면에 보일 모습"/></Field>
    <EffectsEditor scene={draft} index={index} onChange={fx=>update('effects',fx)}/>
    {!isNew&&<p className="muted-text scene-editor-note">원문·묘사·유형을 바꾸면 이 장면의 프롬프트와 연결된 미디어를 다시 만들어야 해요.</p>}
    <div className="scene-editor-actions"><Button kind="secondary" size="sm" onClick={onCancel}>취소</Button><Button size="sm" onClick={()=>onSave(draft)} disabled={!draft.title.trim()}><Check size={14}/> {isNew?'장면 추가':'저장'}</Button></div>
  </div>;
}

/** 장면 종류 표시: 스토리보드에서 정한 이미지/영상 */
function KindBadge({kind}:{kind:'image'|'video'}){return <span className={`kind-badge kind-${kind}`}>{kind==='video'?<Film size={12}/>:<ImageIcon size={12}/>} {kind==='video'?'영상':'이미지'}</span>;}
function PromptCard({scene,onSave,onCopy}:{scene:Scene,onSave:(scene:Scene)=>void,onCopy:(str:string)=>void}){
  const [image,setImage]=useState(scene.imagePrompt);const [video,setVideo]=useState(scene.videoPrompt);
  useEffect(()=>{setImage(scene.imagePrompt);setVideo(scene.videoPrompt);},[scene.id,scene.imagePrompt,scene.videoPrompt]);
  const isVideo=scene.kind==='video';
  const imageField=(rows:number)=><textarea rows={rows} value={image} onChange={e=>setImage(e.target.value)} onBlur={()=>{if(image!==scene.imagePrompt)onSave({...scene,imagePrompt:image});}} placeholder="AI가 생성하거나 직접 작성한 이미지 프롬프트"/>;
  const videoField=(rows:number)=><textarea rows={rows} value={video} onChange={e=>setVideo(e.target.value)} onBlur={()=>{if(video!==scene.videoPrompt)onSave({...scene,videoPrompt:video});}} placeholder="Gemini 등 동영상 생성 도구에 보낼 지시문"/>;
  const primary=isVideo?video:image;
  return <article className="prompt-card"><div className="prompt-card-head"><div><span className="micro">{scene.id} <KindBadge kind={scene.kind}/></span><h3>{scene.title}</h3></div><Tag tone={primary.trim()?'success':'muted'}>{primary.trim()?'준비됨':'입력 필요'}</Tag></div>
    <label className="field"><span className="field-label">{isVideo?'동영상':'이미지'} 생성 프롬프트 · 영어</span>{isVideo?videoField(5):imageField(5)}</label>
    <div className="prompt-card-actions"><Button kind="outline" size="sm" onClick={()=>onCopy(primary)} disabled={!primary}><Copy size={14}/> {isVideo?'동영상':'이미지'} 요청 복사</Button></div>
    <details className="advanced-details"><summary>{isVideo?'이미지 프롬프트 · 선택 사항':'동영상 프롬프트 · 선택 사항'}</summary>{isVideo?imageField(3):videoField(3)}<Button kind="outline" size="sm" onClick={()=>onCopy(isVideo?image:video)} disabled={!(isVideo?image:video)}><Copy size={14}/> {isVideo?'이미지':'동영상'} 요청 복사</Button></details>
  </article>;
}
function JobQueueCard({flash}:{flash:(text:string,type?:'info'|'success'|'error')=>void}){
  const [jobs,setJobs]=useState<GeminiJobRecord[]>([]);
  const refresh=async()=>{try{setJobs(await window.studio.gemini.jobs.list());}catch{/* ignore */}};
  useEffect(()=>{void refresh();return window.studio.gemini.onJobUpdate(()=>{void refresh();});},[]);
  const label:Record<string,string>={queued:'대기',dispatching:'전송 중',waiting:'응답 대기',completed:'완료',failed:'실패',needs_confirmation:'확인 필요',cancelled:'취소됨',cancelling:'취소 중'};
  return <Card className="theme-settings-card"><div className="setting-head"><div className="setting-icon"><ListOrdered size={21}/></div><div><h3>Gemini 작업 큐</h3><p>한 번에 하나의 작업만 실행합니다. 전송 여부가 불분명하면 자동 재전송하지 않습니다.</p></div></div>
    <div className="ai-connect-actions"><Button size="sm" kind="secondary" onClick={()=>void refresh()}>목록 새로고침</Button></div>
    {jobs.length===0?<p className="setting-note">등록된 작업이 없습니다.</p>:<div className="job-list">{jobs.slice().reverse().map(j=><div className="job-row" key={j.jobId}><div><strong>{j.kind}</strong> <Tag tone={j.state==='completed'?'success':j.state==='failed'?'warning':'muted'}>{label[j.state]||j.state}</Tag>{j.phase&&<Tag tone="muted">{PHASE_LABEL[j.phase]||j.phase}</Tag>}<small>{j.jobId.slice(0,8)} · {j.projectId.slice(0,8)}</small>{j.errorMessage&&<p className="setting-note">{j.errorMessage}</p>}</div>
      <div className="ai-connect-actions">
        {j.state==='failed'&&j.executable&&<Button size="sm" onClick={async()=>{await window.studio.gemini.jobs.retry(j.jobId);flash('실패 작업을 다시 대기열에 넣었습니다.','info');void refresh();}}>재시도</Button>}
        {j.state==='needs_confirmation'&&<Button size="sm" kind="outline" onClick={async()=>{await window.studio.gemini.jobs.confirm(j.jobId);flash('사용자 확인 후 재전송 대기열에 넣었습니다.','info');void refresh();}}>확인 후 재전송</Button>}
        {j.state==='needs_confirmation'&&j.sendConfirmed&&<Button size="sm" kind="secondary" onClick={async()=>{await window.studio.gemini.jobs.continue(j.jobId);flash('재전송 없이 응답 대기로 전환했습니다.','info');void refresh();}}>기다리기</Button>}
        {j.state!=='completed'&&j.state!=='cancelled'&&<Button size="sm" kind="ghost" onClick={async()=>{await window.studio.gemini.jobs.cancel(j.jobId);flash('취소 요청을 보냈습니다. 외부 취소가 확인되지 않으면 완료로 표시하지 않습니다.','info');void refresh();}}>취소</Button>}
      </div></div>)}</div>}
  </Card>;
}
function ProjectRow({p,onOpen,onArchive}:{p:ProjectSummary,onOpen:()=>void,onArchive?:()=>void}){
  return <article className={`project-row ${p.draft?'is-draft':''}`} onDoubleClick={onOpen}>
    <div className="row-icon"><BookOpen size={18}/></div>
    <div className="row-primary"><h3>{p.title}{p.draft&&<Tag tone="warning">작성 중</Tag>}</h3><p>{GENRES[p.genre]} · {AUDIENCES[p.audience]} · 마지막 수정 {formatDate(p.updatedAt)}</p></div>
    <span className="row-muted">{p.sceneCount} 장면</span><span className="row-muted">{p.mediaCount} 미디어</span>
    <Button size="sm" kind="secondary" onClick={onOpen}>열기 <ArrowRight size={14}/></Button>
    {onArchive&&<IconButton label="작품 보관 (지우지 않고 보관 목록으로)" onClick={onArchive}><Archive size={16}/></IconButton>}
  </article>;
}
function App(){
  useEffect(()=>{document.title=BRAND.nameKo;},[]);
  const studio=useStudio();const {project,projects,loading,busy,flash,copy,mutate}=studio;
  const batch=useMediaBatch({reload:id=>studio.load(id),flash});
  /** 스토리보드·생성 프롬프트를 다시 만든 뒤에는 그 전에 요청한 미디어 작업 결과(오류·멈춤 안내 포함)를 보여 주지 않는다 */
  const epoch=project?mediaEpoch(project):'';
  const freshJob=(j:GeminiJobRecord|null|undefined)=>j&&(!epoch||j.createdAt>=epoch)?j:null;
  useEffect(()=>{batch.reset();},[project?.id,epoch]);
  const themeApi = useTheme();
  const [view,setView]=useState<View>('home');const [aiStage,setAiStage]=useState<AIStage|null>(null);const [aiView,setAiView]=useState<View|null>(null);const [aiAuto,setAiAuto]=useState(false);
  const [stageJobs,setStageJobs]=useState<Record<AIStage,GeminiJobRecord|null>>(EMPTY_STAGE_JOBS);
  const [imageJobs,setImageJobs]=useState<Record<string,GeminiJobRecord>>({});
  const [videoJobs,setVideoJobs]=useState<Record<string,GeminiJobRecord>>({});
  const [musicJob,setMusicJob]=useState<GeminiJobRecord|null>(null);
  const [probe,setProbe]=useState('');
  const projectRef=useRef(project);projectRef.current=project;const handledJobs=useRef(new Set<string>());
  const [search,setSearch]=useState('');
  const [editingSceneId,setEditingSceneId]=useState<string|null>(null);const [manualPromptFor,setManualPromptFor]=useState<string|null>(null);const [newScene,setNewScene]=useState<Scene|null>(null);
  const [activeAsset,setActiveAsset]=useState<string|null>(null);const [showArchived,setShowArchived]=useState(false);
  const [infoPath,setInfoPath]=useState('');const [appVersion,setAppVersion]=useState('0.1.0');
  const [briefPanel,setBriefPanel]=useState(()=>readPanel(PANEL_KEYS.brief,true));
  const [stepPanel,setStepPanel]=useState(()=>readPanel(PANEL_KEYS.steps,false));
  const [briefPending,setBriefPending]=useState(false);
  const flushRef=useRef<BriefFlush|null>(null);
  const saveState:SaveState=busy?'saving':briefPending?'pending':'saved';
  useEffect(()=>{void window.studio.app.info().then(i=>{setInfoPath(i.dataRoot);if(i.version)setAppVersion(i.version);}).catch(()=>{});},[]);
  useEffect(()=>{if(project&&!activeAsset&&project.assets.length)setActiveAsset(project.assets[0].id);},[project?.id]);
  const toggleBriefPanel=()=>setBriefPanel(v=>{try{localStorage.setItem(PANEL_KEYS.brief,v?'closed':'open');}catch{/* ignore */}return !v;});
  const toggleStepPanel=()=>{setAiStage(null);setStepPanel(v=>{try{localStorage.setItem(PANEL_KEYS.steps,v?'closed':'open');}catch{/* ignore */}return !v;});};
  // Gemini AI 단계(기획 분석·스토리보드·생성 프롬프트·최종 편집 구성) 및 장면별 이미지·동영상·배경음악 생성 작업 상태 구독
  useEffect(()=>{
    const id=project?.id;let alive=true;setStageJobs(EMPTY_STAGE_JOBS);setImageJobs({});setVideoJobs({});setMusicJob(null);
    if(id){
      for(const st of AI_STAGES)void window.studio.gemini.analysis.latest(id,st).then(j=>{if(alive)setStageJobs(o=>({...o,[st]:j}));}).catch(()=>{});
      void window.studio.gemini.image.list(id).then(list=>{if(alive){const m:Record<string,GeminiJobRecord>={};for(const j of list)if(j.sceneId)m[j.sceneId]=j;setImageJobs(m);}}).catch(()=>{});
      void window.studio.gemini.video.list(id).then(list=>{if(alive){const m:Record<string,GeminiJobRecord>={};for(const j of list)if(j.sceneId)m[j.sceneId]=j;setVideoJobs(m);}}).catch(()=>{});
      void window.studio.gemini.music.latest(id).then(j=>{if(alive)setMusicJob(j);}).catch(()=>{});
    }
    return window.studio.gemini.onJobUpdate(job=>{
      if(!alive||job.projectId!==id)return;
      if(isAIStage(job.kind))setStageJobs(o=>({...o,[job.kind]:job}));
      else if(job.kind==='image'&&job.sceneId)setImageJobs(o=>({...o,[job.sceneId!]:job}));
      else if(job.kind==='video'&&job.sceneId)setVideoJobs(o=>({...o,[job.sceneId!]:job}));
      else if(job.kind==='music')setMusicJob(job);
      if(job.outcome==='applied'&&job.appliedRevision&&!handledJobs.current.has(job.jobId+':applied')){
        handledJobs.current.add(job.jobId+':applied');
        void studio.load(job.projectId).then(()=>{
          if(isAIStage(job.kind))flash(STAGE_DONE_FLASH[job.kind],'success');
          else if(job.kind==='image'||job.kind==='video'||job.kind==='music')flash('미디어 생성이 완료되어 작품에 저장했습니다.','success');
        }).catch(err=>flash(String(err),'error'));
      }
    });
  },[project?.id]);
  const openAI=(stage:AIStage,viewAfter?:View,auto=false)=>{setAiStage(stage);setAiView(viewAfter||null);setAiAuto(auto);};
  const closeAI=()=>{setAiStage(null);setAiAuto(false);};
  const go=(v:View)=>{setView(v);if(v!=='brief')setBriefPanel(false);};
  const openProject=async(id:string)=>{const p=await studio.load(id);if(p)go(isEmptyDraft(p)?'brief':'home');};
  const startNew=async(genre?:Genre)=>{const p=await studio.create(genre?{...NEW_DRAFT_BRIEF,genre}:NEW_DRAFT_BRIEF);if(p)go('brief');};
  const archive=async(id:string)=>{if(confirm('이 작품을 보관하시겠습니까? 지우지 않고 보관 목록으로 옮겨집니다.'))await studio.archive(id,true);};
  const restore=async(id:string)=>{await studio.archive(id,false);flash('작품을 복원했습니다.','success');};
  const discard=async(id:string)=>{if(confirm('작성 중인 작품을 지우시겠습니까?')){await studio.discard(id);go('home');}};
  const saveBrief=async(brief:Brief,opts?:{silent?:boolean})=>{if(!project)return;const next={...project,brief,updatedAt:new Date().toISOString()};await studio.save(next);if(!opts?.silent)flash('작품 정보를 저장했습니다.','success');};
  const onBriefChange=async(brief:Brief)=>{if(!project)return;const next=applyBriefAutosave(project,brief);await studio.save(next);};
  const approveOriginal=async(payload:ApprovedOriginalPayload)=>{if(!project)return;const next=approveOriginalInProject(project,payload);await studio.save(next);flash('기준 원문을 확정했습니다.','success');};
  const changeStyle=async(styleId:string)=>{if(!project)return;await studio.save({...project,selection:{...project.selection,styleId}});};
  const changeDirection=async(directionId:string)=>{if(!project)return;await studio.save({...project,selection:{...project.selection,directionId}});};
  const saveScenes=async(scenes:Scene[])=>{if(!project)return;await studio.save({...project,scenes});};
  const saveScene=async(scene:Scene)=>{if(!project)return;const scenes=project.scenes.map(s=>s.id===scene.id?scene:s);await studio.save({...project,scenes});};
  const addScene=async(scene:Scene)=>{if(!project)return;await studio.save({...project,scenes:[...project.scenes,scene]});setNewScene(null);};
  const deleteScene=async(id:string)=>{if(!project||!confirm('이 장면을 지우시겠습니까?'))return;await studio.save({...project,scenes:project.scenes.filter(s=>s.id!==id)});};
  const moveScene=async(id:string,dir:-1|1)=>{if(!project)return;const i=project.scenes.findIndex(s=>s.id===id);const j=i+dir;if(i<0||j<0||j>=project.scenes.length)return;const scenes=[...project.scenes];[scenes[i],scenes[j]]=[scenes[j],scenes[i]];await studio.save({...project,scenes});};
  const importMedia=async(sceneId?:string)=>{if(!project)return;const next=await studio.importAssets(project.id,sceneId);if(next)flash('미디어를 가져왔습니다.','success');};
  const revealAsset=async(assetId:string)=>{if(project)await studio.reveal(project.id,assetId);};
  const exportPackage=async()=>{if(!project)return;const path=await studio.exportFolder(project.id);if(path)flash(`제작 패키지를 내보냈습니다: ${path}`,'success');};
  const importPackage=async()=>{const p=await studio.importProject();if(p){await openProject(p.id);flash('작품을 가져왔습니다.','success');}};
  const copyHandoff=async()=>{if(!project)return;const text=JSON.stringify({schema:'creator.handoff.v1',project:project.id,title:project.brief.title,scenes:project.scenes.map(s=>({id:s.id,title:s.title,narration:s.narration,durationSec:s.durationSec,kind:s.kind,effects:s.effects})),clips:project.assembly.clips},null,2);await copy(text);flash('편집실 전달 정보를 복사했습니다.','success');};
  const startStage=async(stage:AIStage)=>{if(!project)return;try{const r=await window.studio.gemini.analysis.start(project.id,stage);if(r.ok)flash(r.reused?'이미 진행 중인 작업이 있습니다.':'Gemini 작업을 시작했습니다.','info');else flash(r.message||'시작 실패','error');}catch(err){flash(String(err),'error');}};
  const startImage=async(sceneId:string)=>{if(!project)return;try{const r=await window.studio.gemini.image.start(project.id,sceneId);if(r.ok)flash('이미지 생성을 시작했습니다.','info');else flash(r.message||'시작 실패','error');}catch(err){flash(String(err),'error');}};
  const startVideo=async(sceneId:string,useReference=true)=>{if(!project)return;try{const r=await window.studio.gemini.video.start(project.id,sceneId,{useReferenceImage:useReference});if(r.ok)flash('동영상 생성을 시작했습니다.','info');else flash(r.message||'시작 실패','error');}catch(err){flash(String(err),'error');}};
  const startMusic=async()=>{if(!project)return;try{const r=await window.studio.gemini.music.start(project.id);if(r.ok)flash('배경음악 생성을 시작했습니다.','info');else flash(r.message||'시작 실패','error');}catch(err){flash(String(err),'error');}};
  const doProbe=async()=>{try{const r=await window.studio.gemini.probe();setProbe(JSON.stringify(r,null,2));}catch(err){setProbe(String(err));}};
  const filtered=projects.filter(p=>!search||p.title.toLowerCase().includes(search.toLowerCase())||GENRES[p.genre].includes(search));
  const archived=projects.filter(p=>p.archived);
  const active=filtered.filter(p=>!p.archived);
  const currentStep=isStepView(view)?STAGE_ORDER.indexOf(view)+1:0;
  const completed=project?completedSteps(project):0;
  const nextStage=isStepView(view)?STAGE_ORDER[STAGE_ORDER.indexOf(view)+1]:undefined;
  const nextAuto=nextStage?AUTO_START_NEXT[nextStage]:undefined;
  const canNext=project&&nextStage&&stageComplete(project,view as Stage);
  const nextLabel=nextAuto&&nextAuto.empty(project!)?'다음: '+nextAuto.label:'다음';
  const goNext=async()=>{if(!project||!nextStage)return;go(nextStage);if(nextAuto&&nextAuto.empty(project))void startStage(nextAuto.stage);};
  return <div className="app" data-theme={themeApi.theme}>
    <aside className="sidebar">
      <div className="brand-area"><BrandIcon size={56}/><div><strong>{BRAND.nameKo}</strong><small>{BRAND.nameEn}</small></div></div>
      <nav>
        <button className={view==='home'?'active':''} onClick={()=>go('home')}><Home size={18}/> 홈</button>
        <button className={view==='projects'?'active':''} onClick={()=>go('projects')}><Layers3 size={18}/> 내 작품</button>
        {project&&<>
          <div className="nav-sep"/>
          {STAGE_ORDER.map(st=>{const Icon=iconFor[st];return <button key={st} className={view===st?'active':''} onClick={()=>go(st)}>{Icon&&<Icon size={18}/>} {STEP_TITLES[st]}</button>;})}
        </>}
        <div className="nav-sep"/>
        <button className={view==='settings'?'active':''} onClick={()=>go('settings')}><Settings2 size={18}/> 설정</button>
      </nav>
      <div className="sidebar-foot"><small>v{appVersion}</small></div>
    </aside>
    <main className="main">
      {loading&&<div className="loading">불러오는 중…</div>}
      {!loading&&view==='home'&&<HomePage projects={active} onOpen={openProject} onNew={startNew} onArchive={archive} onImport={importPackage}/>}
      {!loading&&view==='projects'&&<ProjectsPage projects={active} archived={archived} search={search} setSearch={setSearch} showArchived={showArchived} setShowArchived={setShowArchived} onOpen={openProject} onNew={startNew} onArchive={archive} onRestore={restore} onImport={importPackage}/>}
      {project&&view==='brief'&&<BriefPage project={project} onChange={onBriefChange} onApprove={approveOriginal} onFlush={flushRef} onPending={setBriefPending} panelOpen={briefPanel} onTogglePanel={toggleBriefPanel}/>}
      {project&&view==='analysis'&&<AnalysisPage project={project} onStyle={changeStyle} onDirection={changeDirection} onStart={()=>startStage('analysis')} job={stageJobs.analysis} onOpenAI={()=>openAI('analysis')}/>}
      {project&&view==='storyboard'&&<StoryboardPage project={project} editingId={editingSceneId} setEditingId={setEditingSceneId} newScene={newScene} setNewScene={setNewScene} onSave={saveScene} onAdd={addScene} onDelete={deleteScene} onMove={moveScene} onStart={()=>startStage('storyboard')} job={stageJobs.storyboard} onOpenAI={()=>openAI('storyboard')}/>}
      {project&&view==='prompt'&&<PromptPage project={project} onSave={saveScene} onCopy={copy} onStart={()=>startStage('prompt')} job={stageJobs.prompt} onOpenAI={()=>openAI('prompt')}/>}
      {project&&view==='media'&&<MediaPage project={project} imageJobs={imageJobs} videoJobs={videoJobs} musicJob={musicJob} onStartImage={startImage} onStartVideo={startVideo} onStartMusic={startMusic} onImport={importMedia} onReveal={revealAsset} activeAsset={activeAsset} setActiveAsset={setActiveAsset} batch={batch} onStartBatch={()=>batch.start(project)}/>}
      {project&&view==='assembly'&&<AssemblyPage project={project} onSave={scenes=>studio.save({...project,scenes})} onStart={()=>startStage('editplan')} job={stageJobs.editplan} onOpenAI={()=>openAI('editplan')}/>}
      {project&&view==='handoff'&&<HandoffPage project={project} onExport={exportPackage} onCopy={copyHandoff}/>}
      {view==='settings'&&<SettingsPage infoPath={infoPath} probe={probe} onProbe={doProbe} themeApi={themeApi} onOpenJobs={()=>setAiStage('analysis')}/>}
      {aiStage&&project&&<AIDock project={project} stage={aiStage} job={stageJobs[aiStage]} onClose={closeAI} onStart={()=>startStage(aiStage)} auto={aiAuto} onNavigate={v=>{if(v)go(v);closeAI();}}/>}
      {flash&&<div className={`toast ${flash.type}`}>{flash.text}</div>}
    </main>
    {project&&isStepView(view)&&view!=='handoff'&&<ActionBar saveState={saveState} current={currentStep} total={TOTAL_STEPS} completed={completed} nextLabel={nextLabel} canNext={!!canNext} onNext={goNext} guide={stepGuide(view)}/>}
  </div>;
}

function HomePage({projects,onOpen,onNew,onArchive,onImport}:{projects:ProjectSummary[],onOpen:(id:string)=>void,onNew:(g?:Genre)=>void,onArchive:(id:string)=>void,onImport:()=>void}){
  return <div className="page home-page">
    <header className="page-head"><div><h1>안녕하세요</h1><p>{BRAND.tagline}</p></div><div className="page-actions"><Button kind="secondary" onClick={onImport}><FolderInput size={16}/> 작품 가져오기</Button><Button onClick={()=>onNew()}><Plus size={16}/> 새 작품</Button></div></header>
    <section className="genre-grid">{GENRE_TILES.map(t=><button key={t.genre} className="genre-tile" onClick={()=>onNew(t.genre)}><t.icon size={28}/><strong>{GENRES[t.genre]}</strong><span>{t.desc}</span></button>)}</section>
    <section><h2>최근 작품</h2>{projects.length===0?<Empty>아직 작품이 없습니다. 위에서 장르를 골라 시작하세요.</Empty>:<div className="project-list">{projects.slice(0,8).map(p=><ProjectRow key={p.id} p={p} onOpen={()=>onOpen(p.id)} onArchive={()=>onArchive(p.id)}/>)}</div>}</section>
  </div>;
}
function ProjectsPage({projects,archived,search,setSearch,showArchived,setShowArchived,onOpen,onNew,onArchive,onRestore,onImport}:{projects:ProjectSummary[],archived:ProjectSummary[],search:string,setSearch:(s:string)=>void,showArchived:boolean,setShowArchived:(v:boolean)=>void,onOpen:(id:string)=>void,onNew:()=>void,onArchive:(id:string)=>void,onRestore:(id:string)=>void,onImport:()=>void}){
  return <div className="page">
    <header className="page-head"><h1>내 작품</h1><div className="page-actions"><div className="search-box"><Search size={16}/><input value={search} onChange={e=>setSearch(e.target.value)} placeholder="제목·장르 검색"/></div><Button kind="secondary" onClick={onImport}><FolderInput size={16}/> 가져오기</Button><Button onClick={onNew}><Plus size={16}/> 새 작품</Button></div></header>
    {projects.length===0?<Empty>검색 결과가 없습니다.</Empty>:<div className="project-list">{projects.map(p=><ProjectRow key={p.id} p={p} onOpen={()=>onOpen(p.id)} onArchive={()=>onArchive(p.id)}/>)}</div>}
    {archived.length>0&&<details className="archived-details" open={showArchived} onToggle={e=>setShowArchived((e.target as HTMLDetailsElement).open)}><summary>보관된 작품 {archived.length}건</summary><div className="project-list">{archived.map(p=><article key={p.id} className="project-row is-archived"><div className="row-icon"><Archive size={18}/></div><div className="row-primary"><h3>{p.title}</h3><p>{GENRES[p.genre]} · 보관 {formatDate(p.updatedAt)}</p></div><Button size="sm" kind="secondary" onClick={()=>onRestore(p.id)}>복원</Button><Button size="sm" onClick={()=>onOpen(p.id)}>열기</Button></article>)}</div></details>}
  </div>;
}
function AnalysisPage({project,onStyle,onDirection,onStart,job,onOpenAI}:{project:StudioProject,onStyle:(id:string)=>void,onDirection:(id:string)=>void,onStart:()=>void,job:GeminiJobRecord|null,onOpenAI:()=>void}){
  const a=project.analysis;
  const phase=phaseView(job);
  if(!a)return <StepLayout title="기획 분석" hint={STAGE_HINTS.analysis}><Empty>아직 분석 결과가 없습니다. <Button onClick={onStart}><Sparkles size={16}/> AI 기획 분석 시작</Button></Empty>{phase&&<p className="muted-text">{phase}</p>}</StepLayout>;
  return <StepLayout title="기획 분석" hint={STAGE_HINTS.analysis} actions={<><Button kind="secondary" size="sm" onClick={onOpenAI}>진행 상황</Button><Button size="sm" onClick={onStart}><RotateCcw size={14}/> AI 다시</Button></>}>
    <div className="analysis-summary"><h2>{a.summary}</h2><p className="emotion">{a.emotion}</p>{a.emotionArc&&<p className="muted-text">{a.emotionArc.join(' → ')}</p>}</div>
    <section><h3>화풍 선택</h3><div className="choice-grid">{a.styles.map(s=><button key={s.id} className={`choice ${project.selection.styleId===s.id?'selected':''}`} onClick={()=>onStyle(s.id)}><strong>{s.label}</strong><span>{s.description}</span></button>)}</div></section>
    <section><h3>연출 방향</h3><div className="choice-grid">{a.directions.map(d=><button key={d.id} className={`choice ${project.selection.directionId===d.id?'selected':''}`} onClick={()=>onDirection(d.id)}><strong>{d.label}</strong><span>{d.description}</span></button>)}</div></section>
    {a.cautions.length>0&&<section><h3>주의점</h3><ul>{a.cautions.map((c,i)=><li key={i}>{c}</li>)}</ul></section>}
    {a.recommendationReason&&<p className="muted-text">추천 이유: {a.recommendationReason}</p>}
  </StepLayout>;
}
function StoryboardPage({project,editingId,setEditingId,newScene,setNewScene,onSave,onAdd,onDelete,onMove,onStart,job,onOpenAI}:{project:StudioProject,editingId:string|null,setEditingId:(id:string|null)=>void,newScene:Scene|null,setNewScene:(s:Scene|null)=>void,onSave:(s:Scene)=>void,onAdd:(s:Scene)=>void,onDelete:(id:string)=>void,onMove:(id:string,dir:-1|1)=>void,onStart:()=>void,job:GeminiJobRecord|null,onOpenAI:()=>void}){
  const scenes=project.scenes;
  const phase=phaseView(job);
  if(!scenes.length&&!newScene)return <StepLayout title="스토리보드" hint={STAGE_HINTS.storyboard}><Empty>아직 장면이 없습니다. <Button onClick={onStart}><Sparkles size={16}/> AI 장면 구성 시작</Button></Empty>{phase&&<p className="muted-text">{phase}</p>}</StepLayout>;
  return <StepLayout title="스토리보드" hint={STAGE_HINTS.storyboard} actions={<><Button kind="secondary" size="sm" onClick={onOpenAI}>진행 상황</Button><Button size="sm" onClick={onStart}><RotateCcw size={14}/> AI 다시</Button><Button size="sm" onClick={()=>setNewScene({id:`S${String(scenes.length+1).padStart(2,'0')}`,title:'새 장면',narration:'',visual:'',durationSec:8,kind:'image',imagePrompt:'',videoPrompt:'',negativePrompt:'',assetId:null,status:'draft'})}><Plus size={14}/> 장면 추가</Button></>}>
    {newScene&&<SceneEditor scene={newScene} index={scenes.length} isNew onCancel={()=>setNewScene(null)} onSave={onAdd}/>}
    <div className="scene-list">{scenes.map((s,i)=><article key={s.id} className="scene-card">
      {editingId===s.id?<SceneEditor scene={s} index={i} isNew={false} onCancel={()=>setEditingId(null)} onSave={sc=>{onSave(sc);setEditingId(null);}}/>:<>
        <div className="scene-head"><span className="micro">{s.id} <KindBadge kind={s.kind}/></span><h3>{s.title}</h3><div className="scene-actions"><IconButton label="위로" onClick={()=>onMove(s.id,-1)} disabled={i===0}><ArrowUp size={14}/></IconButton><IconButton label="아래로" onClick={()=>onMove(s.id,1)} disabled={i===scenes.length-1}><ArrowDown size={14}/></IconButton><IconButton label="수정" onClick={()=>setEditingId(s.id)}><PenLine size={14}/></IconButton><IconButton label="삭제" onClick={()=>onDelete(s.id)}><Trash2 size={14}/></IconButton></div></div>
        <p className="narration">{s.narration}</p>
        <p className="visual">{s.visual}</p>
        <EffectsSummary effects={s.effects}/>
        <div className="scene-meta"><span>{s.durationSec}초</span>{s.mood&&<span>{s.mood}</span>}</div>
      </>}
    </article>)}</div>
  </StepLayout>;
}
function PromptPage({project,onSave,onCopy,onStart,job,onOpenAI}:{project:StudioProject,onSave:(s:Scene)=>void,onCopy:(t:string)=>void,onStart:()=>void,job:GeminiJobRecord|null,onOpenAI:()=>void}){
  const has=project.scenes.some(s=>!!s.imagePrompt||!!s.videoPrompt);
  const phase=phaseView(job);
  if(!has)return <StepLayout title="생성 프롬프트" hint={STAGE_HINTS.prompt}><Empty>아직 생성 프롬프트가 없습니다. <Button onClick={onStart}><Sparkles size={16}/> AI 프롬프트 생성 시작</Button></Empty>{phase&&<p className="muted-text">{phase}</p>}</StepLayout>;
  return <StepLayout title="생성 프롬프트" hint={STAGE_HINTS.prompt} actions={<><Button kind="secondary" size="sm" onClick={onOpenAI}>진행 상황</Button><Button size="sm" onClick={onStart}><RotateCcw size={14}/> AI 다시</Button></>}>
    <div className="prompt-list">{project.scenes.map(s=><PromptCard key={s.id} scene={s} onSave={onSave} onCopy={onCopy}/>)}</div>
    {project.bgmPrompt&&<Card><h3>배경음악 프롬프트</h3><pre className="bgm-prompt">{project.bgmPrompt}</pre><Button size="sm" kind="outline" onClick={()=>onCopy(project.bgmPrompt!)}><Copy size={14}/> 복사</Button></Card>}
  </StepLayout>;
}
function MediaPage({project,imageJobs,videoJobs,musicJob,onStartImage,onStartVideo,onStartMusic,onImport,onReveal,activeAsset,setActiveAsset,batch,onStartBatch}:{project:StudioProject,imageJobs:Record<string,GeminiJobRecord>,videoJobs:Record<string,GeminiJobRecord>,musicJob:GeminiJobRecord|null,onStartImage:(id:string)=>void,onStartVideo:(id:string,useRef?:boolean)=>void,onStartMusic:()=>void,onImport:(sceneId?:string)=>void,onReveal:(id:string)=>void,activeAsset:string|null,setActiveAsset:(id:string|null)=>void,batch:ReturnType<typeof useMediaBatch>,onStartBatch:()=>void}){
  const plan=planMediaBatch(project);
  return <StepLayout title="미디어" hint={STAGE_HINTS.media} actions={<Button onClick={onStartBatch} disabled={batch.running||!plan.length}><WandSparkles size={16}/> 미디어 한 번에 만들기</Button>}>
    {batch.running&&<Card className="batch-card"><p>미디어 생성 중… {batch.progress}</p><Button size="sm" kind="ghost" onClick={batch.stop}>멈추기</Button></Card>}
    <div className="media-scenes">{project.scenes.map(s=>{const asset=sceneAsset(project,s);const imgJob=imageJobs[s.id];const vidJob=videoJobs[s.id];return <article key={s.id} className="media-scene-card">
      <div className="media-scene-head"><span className="micro">{s.id} <KindBadge kind={s.kind}/></span><h3>{s.title}</h3></div>
      <Photo project={project} asset={asset}/>
      <div className="media-actions">
        {s.kind==='image'&&<Button size="sm" onClick={()=>onStartImage(s.id)} disabled={!!imgJob&&imgJob.state!=='failed'&&imgJob.state!=='completed'}><ImageIcon size={14}/> 이미지 생성</Button>}
        {s.kind==='video'&&<Button size="sm" onClick={()=>onStartVideo(s.id)} disabled={!!vidJob&&vidJob.state!=='failed'&&vidJob.state!=='completed'}><Film size={14}/> 동영상 생성</Button>}
        <Button size="sm" kind="secondary" onClick={()=>onImport(s.id)}><Upload size={14}/> 파일 가져오기</Button>
        {asset&&<Button size="sm" kind="ghost" onClick={()=>onReveal(asset.id)}><FolderOpen size={14}/> 폴더 열기</Button>}
      </div>
      {(imgJob||vidJob)&&<p className="muted-text">{phaseView(imgJob||vidJob)}</p>}
    </article>;})}</div>
    <Card><h3>배경음악</h3><Button size="sm" onClick={onStartMusic} disabled={!!musicJob&&musicJob.state!=='failed'&&musicJob.state!=='completed'}><Music2 size={14}/> 배경음악 생성</Button>{musicJob&&<p className="muted-text">{phaseView(musicJob)}</p>}</Card>
  </StepLayout>;
}
function AssemblyPage({project,onSave,onStart,job,onOpenAI}:{project:StudioProject,onSave:(scenes:Scene[])=>void,onStart:()=>void,job:GeminiJobRecord|null,onOpenAI:()=>void}){
  const clips=project.assembly.clips.length?project.assembly.clips:clipsFromScenes(project.scenes);
  const phase=phaseView(job);
  if(!project.scenes.length)return <StepLayout title="최종 편집" hint={STAGE_HINTS.assembly}><Empty>스토리보드가 먼저 필요합니다.</Empty></StepLayout>;
  return <StepLayout title="최종 편집" hint={STAGE_HINTS.assembly} actions={<><Button kind="secondary" size="sm" onClick={onOpenAI}>진행 상황</Button><Button size="sm" onClick={onStart}><Sparkles size={14}/> AI 편집 구성</Button></>}>
    <div className="timeline">{clips.map((c,i)=>{const s=project.scenes.find(sc=>sc.id===c.sceneId);return <div key={c.sceneId} className="clip"><div className="clip-head"><span>{c.sceneId}</span><span>{c.durationSec}초</span></div><div className="clip-body">{s?.title}</div><div className="clip-trans">{TRANSITION_LABEL[c.transition]||c.transition}</div></div>;})}</div>
    {phase&&<p className="muted-text">{phase}</p>}
  </StepLayout>;
}
function HandoffPage({project,onExport,onCopy}:{project:StudioProject,onExport:()=>void,onCopy:()=>void}){
  const ready=readyForHandoff(project);
  return <StepLayout title="편집실 전달" hint={STAGE_HINTS.handoff}>
    {!ready&&<p className="muted-text">미디어가 연결되지 않은 장면이 있습니다. 미디어 화면에서 연결해 주세요.</p>}
    <div className="handoff-actions"><Button onClick={onExport} disabled={!ready}><HardDriveDownload size={16}/> 제작 패키지 내보내기</Button><Button kind="secondary" onClick={onCopy}><Copy size={16}/> 전달 정보 복사</Button></div>
    <p className="muted-text">내보낸 폴더를 고모 편집실에서 열면 녹음과 최종 편집을 할 수 있습니다.</p>
  </StepLayout>;
}
function SettingsPage({infoPath,probe,onProbe,themeApi,onOpenJobs}:{infoPath:string,probe:string,onProbe:()=>void,themeApi:ReturnType<typeof useTheme>,onOpenJobs:()=>void}){
  return <div className="page settings-page">
    <header className="page-head"><h1>설정</h1></header>
    <Card><h3>테마</h3><div className="theme-options">{THEMES.map(t=><button key={t} className={themeApi.theme===t?'active':''} onClick={()=>themeApi.setTheme(t)}>{THEME_META[t].label}</button>)}</div></Card>
    <Card><h3>데이터 위치</h3><p className="muted-text">{infoPath}</p><Button size="sm" kind="secondary" onClick={()=>window.studio.app.openFolder('')}>폴더 열기</Button></Card>
    <Card><h3>Gemini 연결 확인</h3><Button size="sm" onClick={onProbe}>프로브</Button>{probe&&<pre className="probe-result">{probe}</pre>}</Card>
    <JobQueueCard flash={()=>{}}/>
  </div>;
}

export default App;
