/* V4.3.0 — Nhật ký tổng hợp dành riêng cho quản trị viên.
 * Đọc lịch sử đã có: history (xã/phường) và north_history (Ban phía Bắc).
 * Không ghi hoặc thay đổi dữ liệu hiện hành. Firestore Rules phải bảo vệ quyền đọc.
 */
import {db as fs} from './firebase.js';
import {collection,getDocs,query,where,orderBy,limit,startAfter,Timestamp} from 'https://www.gstatic.com/firebasejs/12.19.0/firebase-firestore.js';
import {UNITS,METRIC_MAP,STAGE_MAP,STATUS,fmtNumber,asDate} from './data.js';
import {NORTH_TASK_MAP} from './north_data.js';

const PAGE_SIZE=100;
const VIETNAM_OFFSET_MS=7*60*60*1000;
const SOURCES={history:'Số liệu xã, phường',north_history:'Ban Quản lý phía Bắc'};
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const dateFmt=new Intl.DateTimeFormat('vi-VN',{timeZone:'Asia/Ho_Chi_Minh',day:'2-digit',month:'2-digit',year:'numeric',hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false});
let context=null,requestId=0;
const state={period:'week',from:'',to:'',source:'all',actor:'all',range:null,entries:[],cursor:{},more:{},loading:false,errors:[]};

const isAdmin=()=>!!context?.getUser()&&context?.getProfile()?.active===true&&context.getProfile().role==='admin';
const toDate=value=>asDate(value);
const dateText=value=>{const d=toDate(value);return d?dateFmt.format(d):'Không rõ thời gian';};
const numberText=(value,unit)=>value===null||value===undefined?'—':`${fmtNumber(value,unit)}${unit?' '+unit:''}`;
const yyyyMmDd=d=>`${d.getUTCFullYear()}-${String(d.getUTCMonth()+1).padStart(2,'0')}-${String(d.getUTCDate()).padStart(2,'0')}`;

// Mốc tuần/tháng giữ nguyên giờ-phút-giây tại Việt Nam, không trôi ngày theo UTC.
function rangeFor(period,from,to,now=new Date()){
  if(period==='custom'){
    const valid=x=>/^\d{4}-\d{2}-\d{2}$/.test(x)&&!Number.isNaN(Date.parse(`${x}T00:00:00+07:00`))&&
      yyyyMmDd(new Date(Date.parse(`${x}T00:00:00+07:00`)+VIETNAM_OFFSET_MS))===x;
    if(!valid(from)||!valid(to))throw Error('Vui lòng chọn đủ hai ngày bắt đầu và kết thúc hợp lệ.');
    if(from>to)throw Error('Ngày bắt đầu không được sau ngày kết thúc.');
    const start=new Date(`${from}T00:00:00+07:00`);
    const end=new Date(Math.min(now.getTime(),new Date(`${to}T23:59:59.999+07:00`).getTime()));
    if(start>end)throw Error('Khoảng thời gian phải bắt đầu trước thời điểm hiện tại.');
    return {start,end};
  }
  const shifted=new Date(now.getTime()+VIETNAM_OFFSET_MS);
  const previous=new Date(shifted.getTime());
  if(period==='month'){
    const day=previous.getUTCDate();
    previous.setUTCDate(1);
    previous.setUTCMonth(previous.getUTCMonth()-1);
    const daysInMonth=new Date(Date.UTC(previous.getUTCFullYear(),previous.getUTCMonth()+1,0)).getUTCDate();
    previous.setUTCDate(Math.min(day,daysInMonth));
  }else{
    previous.setUTCDate(previous.getUTCDate()-7);
  }
  return {start:new Date(previous.getTime()-VIETNAM_OFFSET_MS),end:now};
}

function defaultDates(){
  const today=new Date(Date.now()+VIETNAM_OFFSET_MS);
  const previous=new Date(today.getTime());previous.setUTCDate(previous.getUTCDate()-7);
  return {from:yyyyMmDd(previous),to:yyyyMmDd(today)};
}

export function auditInit(args){context=args;const d=defaultDates();state.from=d.from;state.to=d.to;}
export function auditStop(){requestId++;state.entries=[];state.range=null;state.cursor={};state.more={};state.loading=false;state.errors=[];}

export async function auditLoad({append=false}={}){
  if(!isAdmin()||(append&&state.loading))return;
  let range;
  try{range=append?state.range:rangeFor(state.period,state.from,state.to);}catch(error){requestId++;state.loading=false;state.errors=[error.message];state.entries=[];state.range=null;state.cursor={};state.more={};context?.redraw();return;}
  if(!range)return;
  const id=++requestId;
  state.loading=true;
  if(!append){state.entries=[];state.cursor={};state.more={};state.errors=[];state.range=range;}
  context?.redraw();
  const names=Object.keys(SOURCES).filter(name=>!append||state.more[name]);
  const results=await Promise.allSettled(names.map(async name=>{
    const constraints=[where('at','>=',Timestamp.fromDate(range.start)),where('at','<=',Timestamp.fromDate(range.end)),orderBy('at','desc'),limit(PAGE_SIZE)];
    if(append&&state.cursor[name])constraints.push(startAfter(state.cursor[name]));
    const snapshot=await getDocs(query(collection(fs,name),...constraints));
    return {name,snapshot};
  }));
  if(id!==requestId||!isAdmin())return;
  const next=append?[...state.entries]:[];
  results.forEach((result,i)=>{
    const name=names[i];
    if(result.status==='rejected'){
      state.errors.push(`Không đọc được ${SOURCES[name]}. Kiểm tra kết nối và quyền đọc Firestore.`);
      state.more[name]=false;
      console.error(`Audit read ${name}:`,result.reason);
      return;
    }
    const docs=result.value.snapshot.docs;
    next.push(...docs.map(d=>({id:`${name}:${d.id}`,source:name,...d.data()})));
    state.cursor[name]=docs.at(-1)||null;
    state.more[name]=docs.length===PAGE_SIZE;
  });
  next.sort((a,b)=>(toDate(b.at)?.getTime()||0)-(toDate(a.at)?.getTime()||0)||a.id.localeCompare(b.id));
  state.entries=next;
  state.loading=false;
  context?.redraw();
}

function person(uid,entry){
  const profile=context?.getProfiles()?.find(p=>p.id===uid);
  const displayName=profile?.displayName||entry?.createdByName||entry?.createdByEmail||uid||'Không rõ tài khoản';
  const email=profile?.email||entry?.createdByEmail||'';
  return {displayName,email,uid};
}
function actionName(entry){
  if(entry.action==='delete'||entry.action==='clear')return 'Xóa dữ liệu';
  if(entry.action==='create'||(entry.source==='history'&&entry.before?.target==null))return 'Nhập mới';
  if(entry.source==='history'&&entry.after?.target===0&&entry.after?.completed===0&&entry.after?.status==='chua_thuc_hien'&&
    (entry.before?.target!==0||entry.before?.completed!==0||entry.before?.status!=='chua_thuc_hien'))return 'Đặt về 0';
  return 'Cập nhật';
}
function entryDetails(entry){
  if(entry.source==='history'){
    const unit=UNITS.find(u=>u.id===entry.unitId),metric=METRIC_MAP[entry.metricId];
    const stage=metric?STAGE_MAP[metric.stage]:null;
    const before=entry.before||{},after=entry.after||{},deleted=entry.action==='delete';
    const parts=[];
    if(before.target!==after.target&&(!deleted||before.target!==undefined))parts.push(`Tổng phải thực hiện: ${numberText(before.target,metric?.unit)} → ${deleted?'Đã xóa':numberText(after.target,metric?.unit)}`);
    if(before.completed!==after.completed)parts.push(`Đã thực hiện: ${numberText(before.completed,metric?.unit)} → ${deleted?'Đã xóa':numberText(after.completed,metric?.unit)}`);
    if(before.status!==after.status)parts.push(`Trạng thái: ${STATUS[before.status]||'—'} → ${deleted?'Đã xóa':STATUS[after.status]||'—'}`);
    if((before.startDate||'')!==(after.startDate||''))parts.push(`Ngày bắt đầu: ${before.startDate||'—'} → ${after.startDate||'—'}`);
    if((before.endDate||'')!==(after.endDate||''))parts.push(`Ngày kết thúc: ${before.endDate||'—'} → ${after.endDate||'—'}`);
    if(entry.note&&!deleted)parts.push(`Ghi chú: ${entry.note}`);
    return {sourceLabel:stage?.kind==='tdc'||entry.metricId?.startsWith('tdc_')?'Tái định cư':'Giải phóng mặt bằng',place:unit?.name||entry.unitId||'Không rõ địa phương',subject:metric?`${metric.code} · ${metric.label}`:entry.metricId||'Không rõ chỉ tiêu',changes:parts};
  }
  const task=NORTH_TASK_MAP[entry.taskId],before=entry.before||{},after=entry.after||{},changes=[];
  if(before.status!==after.status)changes.push(`Trạng thái: ${STATUS[before.status]||'—'} → ${STATUS[after.status]||'—'}`);
  if((before.startDate||'')!==(after.startDate||''))changes.push(`Ngày bắt đầu: ${before.startDate||'—'} → ${after.startDate||'—'}`);
  if((before.endDate||'')!==(after.endDate||''))changes.push(`Ngày kết thúc: ${before.endDate||'—'} → ${after.endDate||'—'}`);
  if(before.note!==after.note&&(before.note||after.note))changes.push(`Ghi chú: ${before.note||'—'} → ${after.note||'—'}`);
  if(entry.action==='clear')changes.push('Đã đưa đầu việc về trạng thái chưa có dữ liệu.');
  return {sourceLabel:'Ban Quản lý phía Bắc',place:task?.area==='utility'?'Công trình hạ tầng kỹ thuật':'Dự án thành phần 1',subject:task?`${task.code} · ${task.label}`:entry.taskId||'Không rõ đầu việc',changes};
}

function actorOptions(){
  const profiles=context?.getProfiles()||[];
  const ids=new Set([...profiles.map(p=>p.id),...state.entries.map(e=>e.createdBy).filter(Boolean)]);
  return [...ids].map(uid=>({uid,label:person(uid).displayName})).sort((a,b)=>a.label.localeCompare(b.label,'vi'));
}
function filteredEntries(){return state.entries.filter(e=>(state.source==='all'||e.source===state.source)&&(state.actor==='all'||e.createdBy===state.actor));}
export function auditRender(){
  if(!isAdmin())return '<div class="page-header"><div><h1 class="page-title">Không có quyền truy cập</h1><p class="page-desc">Chỉ quản trị viên được xem nhật ký tổng hợp.</p></div></div>';
  const entries=filteredEntries(),hasMore=Object.values(state.more).some(Boolean);
  const periodOptions=[['week','7 ngày qua (cùng giờ tuần trước)'],['month','1 tháng qua (ngày tương ứng)'],['custom','Khoảng ngày tùy chọn']];
  const options=actorOptions();
  return `<div class="page-header"><div><div class="eyebrow">QUẢN TRỊ HỆ THỐNG</div><h1 class="page-title">Nhật ký cập nhật dữ liệu</h1><p class="page-desc">Tra cứu tài khoản, thời điểm và nội dung thay đổi của các xã/phường và Ban Quản lý phía Bắc.</p></div></div>
  <section class="panel audit-filter-panel">
   <div class="audit-filter-grid">
    <label class="audit-field"><span>Khoảng thời gian</span><select class="field-select" data-audit-filter="period">${periodOptions.map(([value,label])=>`<option value="${value}" ${value===state.period?'selected':''}>${label}</option>`).join('')}</select></label>
    <label class="audit-field"><span>Nguồn cập nhật</span><select class="field-select" data-audit-filter="source"><option value="all">Tất cả nguồn</option>${Object.entries(SOURCES).map(([value,label])=>`<option value="${value}" ${value===state.source?'selected':''}>${label}</option>`).join('')}</select></label>
    <label class="audit-field"><span>Tài khoản cập nhật</span><select class="field-select" data-audit-filter="actor"><option value="all">Tất cả tài khoản</option>${options.map(o=>`<option value="${esc(o.uid)}" ${state.actor===o.uid?'selected':''}>${esc(o.label)}</option>`).join('')}</select></label>
   </div>
   ${state.period==='custom'?`<div class="audit-custom-dates"><label class="audit-field"><span>Từ ngày (00:00)</span><input class="field-input" type="date" data-audit-filter="from" value="${esc(state.from)}" required></label><label class="audit-field"><span>Đến hết ngày (23:59)</span><input class="field-input" type="date" data-audit-filter="to" value="${esc(state.to)}" required></label><button type="button" class="btn btn-primary" data-action="audit-apply">Áp dụng</button></div>`:''}
   <div class="audit-filter-footer"><p>${state.range?`Đang xem từ <strong>${esc(dateText(state.range.start))}</strong> đến <strong>${esc(dateText(state.range.end))}</strong> (giờ Việt Nam).`:'Chọn khoảng thời gian để tải nhật ký.'}</p><button type="button" class="btn btn-soft" data-action="audit-refresh" ${state.loading?'disabled':''}>↻ Làm mới</button></div>
  </section>
  <section class="panel audit-results">
   <div class="audit-results-header"><div><h2 class="panel-title">Danh sách lần cập nhật</h2><p class="subtext">Đã tải ${state.entries.length} bản ghi; ${entries.length} bản ghi phù hợp bộ lọc hiện tại.</p></div><span class="audit-total">${entries.length} lần</span></div>
   ${state.errors.map(error=>`<div class="audit-error" role="alert">${esc(error)}</div>`).join('')}
   ${state.loading&&state.entries.length===0?'<div class="audit-empty">Đang tải nhật ký từ hệ thống…</div>':''}
   ${!state.loading&&entries.length===0?'<div class="audit-empty">Không có bản ghi phù hợp trong phần nhật ký đã tải.</div>':''}
   <div class="audit-list">${entries.map(entry=>{
     const detail=entryDetails(entry),actor=person(entry.createdBy,entry),action=actionName(entry);
     return `<article class="audit-entry"><div class="audit-entry-top"><div class="audit-badges"><span class="audit-tag ${entry.source==='north_history'?'audit-tag-north':''}">${esc(detail.sourceLabel)}</span><span class="audit-tag audit-tag-action ${action==='Xóa dữ liệu'?'audit-tag-delete':''}">${esc(action)}</span></div><time>${esc(dateText(entry.at))}</time></div>
       <div class="audit-entry-content"><div class="audit-place">${esc(detail.place)}</div><h3>${esc(detail.subject)}</h3><div class="audit-changes">${detail.changes.length?detail.changes.map(change=>`<div>${esc(change)}</div>`).join(''):'Không có chi tiết thay đổi trong bản ghi cũ.'}</div></div>
       <div class="audit-actor"><span>👤 <strong>${esc(actor.displayName)}</strong></span>${actor.email?`<span>${esc(actor.email)}</span>`:''}<span class="audit-uid">UID: ${esc(actor.uid||'Không xác định')}</span></div>
      </article>`;
   }).join('')}</div>
   ${hasMore?`<div class="audit-more"><button type="button" class="btn btn-primary" data-action="audit-more" ${state.loading?'disabled':''}>${state.loading?'Đang tải thêm…':'Tải thêm các bản ghi cũ hơn'}</button><p>Bộ lọc tài khoản và nguồn áp dụng trên những bản ghi đã tải; chọn “Tải thêm” để xem các lần cập nhật cũ hơn trong khoảng thời gian.</p></div>`:''}
   <p class="audit-notice">Nhật ký này ghi nhận các lần lưu hoặc xóa dữ liệu trong hai phân hệ, không phải lịch sử đăng nhập. Các bản ghi cũ chỉ hiển thị chi tiết mà hệ thống đã lưu tại thời điểm đó.</p>
  </section>`;
}

export function auditHandleChange(el){
  const field=el.dataset.auditFilter;
  if(!field)return false;
  if(field==='period'){
    if(!['week','month','custom'].includes(el.value))return true;
    state.period=el.value;
    if(el.value==='custom'){
      requestId++;state.loading=false;state.entries=[];state.range=null;state.cursor={};state.more={};state.errors=[];
      context?.redraw();
    }else{auditLoad();}
  }else if(field==='source'||field==='actor'){
    state[field]=el.value;context?.redraw();
  }else if(field==='from'||field==='to'){
    state[field]=el.value;
  }
  return true;
}
export function auditHandleAction(el){
  if(!el.dataset.action?.startsWith('audit-'))return false;
  if(!isAdmin())return true;
  if(el.dataset.action==='audit-more')auditLoad({append:true});
  if(el.dataset.action==='audit-apply'||el.dataset.action==='audit-refresh')auditLoad();
  return true;
}
