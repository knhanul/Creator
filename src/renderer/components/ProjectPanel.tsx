import {History} from 'lucide-react';
import type {Brief,StudioProject} from '../../shared/types';
import {Field} from './UI';
import {SidePanel} from './Shell';

const formatDate=(d:string)=>new Date(d).toLocaleDateString('ko-KR',{month:'short',day:'numeric'});

/** 오른쪽 '작품 속성' 창: 작품 전체에 걸친 설정(영상 길이·화면 비율·권한)과 원문 변경 이력 */
export function ProjectPropsPanel({project,brief,onChange,onClose}:{project:StudioProject,brief:Brief,onChange:(patch:Partial<Brief>)=>void,onClose:()=>void}){
  const history=project.originalHistory||[];
  const isShorts=brief.aspectRatio==='9:16';
  const isLongForShorts=isShorts && brief.targetDuration>90;

  return <SidePanel title="작품 속성" onClose={onClose}>
    <section className="prop-section">
      <h4>제작 설정</h4>
      <Field label="목표 영상 길이"><div className="unit-input"><input type="number" min="10" max="3600" value={brief.targetDuration} onChange={e=>onChange({targetDuration:Math.max(10,Number(e.target.value)||10)})}/><span>초</span></div></Field>
      <Field label="화면 비율 / 형식">
        <select value={brief.aspectRatio} onChange={e=>onChange({aspectRatio:e.target.value as Brief['aspectRatio']})}>
          <option value="16:9">16:9 가로형 · 일반 유튜브</option>
          <option value="9:16">9:16 세로형 · 숏츠</option>
          <option value="1:1">1:1 정사각형</option>
        </select>
      </Field>
      {isShorts && <p className="prop-note" style={{color:'var(--color-warning)'}}>숏츠는 보통 15~60초가 적합합니다. 세로 구도·닫이 있는 샷·빠른 리듬이 좋습니다.</p>}
      {isLongForShorts && <p className="prop-note" style={{color:'var(--color-danger)'}}>⚠️ 목표 길이가 숏츠에 맞지 않게 깁니다. 60초 이내로 줄이는 것을 권장합니다.</p>}
      <p className="prop-note">AI 기획을 시작하면 이 작품의 원문이 외부 Gemini로 전송됩니다. 화면 비율은 스토리보드·프롬프트·미디어 생성에 반영됩니다.</p>
    </section>
    <section className="prop-section">
      <h4><History size={13}/> 원문 변경 이력 {history.length>0&&<span className="muted-text">{history.length}건</span>}</h4>
      {history.length===0?<p className="prop-empty">아직 바뀐 적이 없어요. 원문을 고치면 이전 원문이 여기에 보존돼요.</p>:
        <div className="original-history-list">
          {history.slice().reverse().map(h=><details key={`${h.version}-${h.archivedAt}`} className="original-history-item">
            <summary><strong>v{h.version}</strong> · {h.title||'제목 없음'} <span className="muted-text">{formatDate(h.archivedAt)}</span></summary>
            {h.reason&&<small className="muted-text">사유: {h.reason}</small>}
            <pre>{h.originalText.slice(0,400)}{h.originalText.length>400?'…':''}</pre>
          </details>)}
        </div>}
    </section>
  </SidePanel>;
}
