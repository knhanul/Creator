import {useCallback,useRef,useState} from 'react';
import type {GeminiAnalysisStartResult,GeminiJobRecord,MediaWorkflowPhase,StudioProject,VideoStartOptions} from '../../shared/types';
import {inspectImagePass,planMediaBatch,resolveMediaWorkflowPhase,type MediaBatchStep} from '../../shared/media-batch';
import {findSceneReferenceImage} from '../../shared/reference-image';

export type MediaBatchStatus='idle'|'running'|'stopping'|'paused'|'needs_user'|'failed'|'done';
export interface MediaBatchState{
  status:MediaBatchStatus;
  phase:MediaWorkflowPhase;
  projectId:string|null;
  current:MediaBatchStep|null;
  done:number;
  total:number;
  message:string;
}
const IDLE:MediaBatchState={status:'idle',phase:'IMAGE_PASS',projectId:null,current:null,done:0,total:0,message:''};
const TERMINAL=new Set(['completed','failed','cancelled']);
const stepKey=(s:MediaBatchStep)=>`${s.kind}:${s.sceneId||''}`;

/**
 * 작업 하나가 끝날 때까지 기다린다 (이벤트 + 2.5초마다 목록 확인).
 * - READY_FOR_USER_DOWNLOAD(Gemini 생성 완료 · 사용자 다운로드 대기) 상태일 때는 멈추지 않고
 *   사용자가 Gemini에서 다운로드 버튼을 눌러 자동 연결(completed + applied)되거나 수동 연결될 때까지 대기한다.
 */
function waitJob(
  jobId:string,
  opts?:{
    onUserDownloadReady?:(j:GeminiJobRecord)=>void;
    isStopRequested?:()=>boolean;
    isStepAlreadyLinked?:()=>Promise<boolean>;
  }
):Promise<GeminiJobRecord>{
  return new Promise(resolve=>{
    let finished=false;
    let notifiedReady=false;
    const done=(j:GeminiJobRecord)=>{if(finished)return;finished=true;off();clearInterval(timer);resolve(j);};
    const check=(j:GeminiJobRecord)=>{
      if(j.jobId!==jobId)return;
      if(TERMINAL.has(j.state)){done(j);return;}
      if(j.state==='needs_confirmation'){
        if(j.errorCode==='READY_FOR_USER_DOWNLOAD'){
          if(!notifiedReady){
            notifiedReady=true;
            opts?.onUserDownloadReady?.(j);
          }
          if(opts?.isStopRequested?.()){
            done(j);
          }
          return;
        }
        done(j);
      }
    };
    const off=window.studio.gemini.onJobUpdate(check);
    const timer=setInterval(()=>{
      void (async()=>{
        if(opts?.isStopRequested?.()){
          const list=await window.studio.gemini.jobs.list().catch(()=>[]);
          const j=list.find(x=>x.jobId===jobId);
          if(j)done(j);
          return;
        }
        if(notifiedReady&&opts?.isStepAlreadyLinked){
          const linked=await opts.isStepAlreadyLinked().catch(()=>false);
          if(linked){
            const list=await window.studio.gemini.jobs.list().catch(()=>[]);
            const j=list.find(x=>x.jobId===jobId);
            if(j){done({...j,state:'completed',outcome:'applied'});return;}
          }
        }
        const list=await window.studio.gemini.jobs.list().catch(()=>[]);
        const j=list.find(x=>x.jobId===jobId);
        if(j)check(j);
      })();
    },2500);
  });
}

/**
 * 「미디어 한 번에 만들기」 상태 기계:
 * IMAGE_PASS(시나리오 순서로 완성 이미지 + 영상 기준 이미지 모두 생성)
 * → IMAGE_REVIEW(이미지 전체 검증)
 * → VIDEO_PREP(공통 스타일 참조 시트 준비·확정)
 * → VIDEO_PASS(Gemini 동영상 모드 새 채팅 전환 + 공통 참조 시트 & 장면 기준 이미지 첨부해 동영상 생성)
 * → MUSIC_PASS(배경음악)
 * → DONE
 */
export function useMediaBatch(opts:{reload:(id:string)=>Promise<unknown>,flash:(t:string,type?:'info'|'success'|'error')=>void}){
  const [state,setState]=useState<MediaBatchState>(IDLE);
  const stopRef=useRef(false);const runningRef=useRef(false);
  const {reload,flash}=opts;

  const start=useCallback(async(projectId:string,o:{music?:boolean;onlyPhase?:'image'|'video';videoOptions?:VideoStartOptions}={})=>{
    if(runningRef.current)return;
    runningRef.current=true;stopRef.current=false;
    let done=0;let lastKey='';
    let videoPrepDone=false;
    const pause=(message:string,status:MediaBatchStatus='paused',phase?:MediaWorkflowPhase)=>{
      setState(s=>({...s,status,phase:phase||s.phase,current:null,message}));
    };
    try{
      const initialProj=await window.studio.projects.read(projectId);
      const first=planMediaBatch(initialProj,o);
      if(!first.length){
        setState({...IDLE,status:'done',phase:'DONE',projectId,message:'만들 미디어가 남아 있지 않아요.'});
        return;
      }
      setState({
        status:'running',
        phase:resolveMediaWorkflowPhase(initialProj,{music:o.music}),
        projectId,
        current:null,
        done:0,
        total:first.length,
        message:''
      });

      for(;;){
        if(stopRef.current){
          pause('멈췄어요. 「이어서 만들기」를 누르면 이미 완성된 작업은 건너뛰고 남은 것부터 다시 시작해요.','paused');
          return;
        }
        const p:StudioProject=await window.studio.projects.read(projectId);
        const plan=planMediaBatch(p,o);
        if(!plan.length){
          setState(s=>({...s,status:'done',phase:'DONE',current:null,done:s.total,message:'모든 미디어를 만들고 장면에 연결했어요.'}));
          flash('미디어를 모두 만들고 장면에 연결했어요.','success');
          return;
        }
        const step=plan[0];

        if(o.onlyPhase==='image'&&step.kind!=='image'&&step.kind!=='reference'){
          const imgCheck=inspectImagePass(p);
          setState(s=>({...s,status:'paused',phase:'IMAGE_REVIEW',current:null,message:`이미지 패스 완료(${imgCheck.summaryText}). 참조 시트를 확인한 뒤 「동영상 제작 시작」을 눌러 주세요.`}));
          flash(`이미지 제작이 완료되었습니다(${imgCheck.summaryText}).`,'success');
          return;
        }

        // 이미지 패스에서 동영상 패스로 넘어가는 경계 단계: 전체 이미지 검증 + 공통 스타일 참조 시트 확정
        if(step.kind==='video'&&!videoPrepDone){
          const imgCheck=inspectImagePass(p);
          if(!imgCheck.ready){
            const missingNames=imgCheck.missingScenes.map(m=>m.sceneId).join(', ');
            pause(`이미지 검수 필요: 아직 ${missingNames} 장면의 이미지(또는 영상 기준 이미지)가 연결되지 않아 동영상 제작으로 넘어가지 않았습니다. 아래 장면 카드에서 복구한 뒤 「이어서 만들기」를 눌러 주세요.`,'needs_user','IMAGE_REVIEW');
            return;
          }
          setState(s=>({...s,phase:'VIDEO_PREP',current:step,message:`${imgCheck.summaryText} · 공통 스타일 참조 세트를 준비하는 중…`}));
          if(window.studio.assets.buildReferenceSheets){
            try{
              await window.studio.assets.buildReferenceSheets(projectId,{
                mode:o.videoOptions?.sheetMode,
                prioritySceneIds:o.videoOptions?.prioritySceneIds
              });
            }catch{/* 참조 시트 사전 생성 실패 시 startVideo 내부에서 재시도 */}
          }
          videoPrepDone=true;
        }

        const currentPhase:MediaWorkflowPhase=
          step.kind==='image'||step.kind==='reference'?'IMAGE_PASS'
          :step.kind==='video'?'VIDEO_PASS'
          :'MUSIC_PASS';

        if(stepKey(step)===lastKey){
          pause(`${step.label}을(를) 만들었지만 장면에 연결되지 않았어요. 아래 장면 카드에서 최근 다운로드 선택이나 드래그로 연결한 뒤 「이어서 만들기」를 눌러 주세요.`,'needs_user',currentPhase==='IMAGE_PASS'?'IMAGE_REVIEW':currentPhase);
          return;
        }
        lastKey=stepKey(step);
        setState(s=>({...s,status:stopRef.current?'stopping':'running',phase:currentPhase,current:step,done,total:Math.max(s.total,done+plan.length),message:''}));

        let r:GeminiAnalysisStartResult;
        if(step.kind==='music'){
          r=await window.studio.gemini.music.start(projectId);
        }else if(step.kind==='video'){
          const refImg=findSceneReferenceImage(p,step.sceneId!);
          if(!refImg&&o.videoOptions?.textOnly!==true){
            pause(`${step.sceneId} 장면의 영상 기준 이미지가 없습니다. 기준 이미지를 먼저 생성하거나 수동 연결한 뒤 「이어서 만들기」를 눌러 주세요.`,'needs_user','IMAGE_REVIEW');
            return;
          }
          r=await window.studio.gemini.video.start(projectId,step.sceneId!,{
            useReferenceImage:o.videoOptions?.textOnly?!o.videoOptions.textOnly:true,
            useStyleSheets:o.videoOptions?.useStyleSheets!==false,
            prioritySceneIds:o.videoOptions?.prioritySceneIds,
            sheetMode:o.videoOptions?.sheetMode
          });
        }else{
          r=await window.studio.gemini.image.start(projectId,step.sceneId!);
        }
        if(!r.ok||!r.job){
          pause(`${step.label}: ${r.message||'시작하지 못했어요.'}`,'needs_user',currentPhase);
          return;
        }
        const job=await waitJob(r.job.jobId,{
          onUserDownloadReady:()=>{
            setState(s=>({
              ...s,
              message:`✨ ${step.label} 생성 완료! Gemini 화면에서 다운로드 버튼을 누르면 자동 연결 후 다음 순서로 넘어갑니다.`
            }));
          },
          isStopRequested:()=>stopRef.current,
          isStepAlreadyLinked:async()=>{
            const latestProj=await window.studio.projects.read(projectId);
            const remain=planMediaBatch(latestProj,o);
            return !remain.some(st=>stepKey(st)===stepKey(step));
          }
        });
        if(job.state==='needs_confirmation'){
          const generatedNote=job.mediaGeneratedOnGemini?' (생성됨 · 파일 수집 필요)':'';
          pause(`${step.label}${generatedNote}: ${job.errorMessage||'Gemini 화면에서 확인이 필요해요.'} 아래 장면 카드에서 복구한 뒤 「이어서 만들기」를 눌러 주세요.`.trim(),'needs_user',currentPhase);
          return;
        }
        if(job.state!=='completed'||job.outcome!=='applied'){
          pause(`${step.label}: ${job.errorMessage||'만들지 못했어요.'} 아래 장면 카드에서 확인한 뒤 「이어서 만들기」를 눌러 주세요.`,'failed',currentPhase);
          return;
        }
        done++;
        await reload(projectId);
      }
    }catch(e){
      pause(e instanceof Error?e.message:String(e),'failed');
    }finally{
      runningRef.current=false;stopRef.current=false;
    }
  },[flash,reload]);

  /** 지금 만드는 것까지 끝내고 멈춤 */
  const stop=useCallback(()=>{if(!runningRef.current)return;stopRef.current=true;setState(s=>({...s,status:'stopping'}));},[]);
  const reset=useCallback(()=>{if(!runningRef.current)setState(IDLE);},[]);
  return {state,start,stop,reset,running:()=>runningRef.current};
}
