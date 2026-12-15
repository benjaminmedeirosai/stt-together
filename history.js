import {postAudio} from './speech.js'
import {wav} from './gate.js'

const ms = value => Number.isFinite(value) ? Math.round(value)+' ms' : '—'
const sec = value => (value/1000).toFixed(2)+' s'
const interval = part => (part.startMs/1000).toFixed(2)+'–'+sec(part.endMs)
const element = (tag,text,cls='')=>{
  const el=document.createElement(tag)
  el.textContent=text
  el.className=cls
  return el
}
export function groupClips(items) {
  const groups=new Map()
  for (const item of items) {
    const {conversation,speaker} = item.info
    const key = conversation?.id || (speaker ? 'legacy' : 'examples')
    if (!groups.has(key)) groups.set(key,{
      key, name:conversation?.name || (speaker?'Earlier room clips':'Testing examples'),
      room:conversation?.roomId?.slice(0,6),roomName:conversation?.roomName,
      date:conversation?.startedAt || item.time*1000,items:[]
    })
    groups.get(key).items.push(item)
  }
  for (const group of groups.values()) {
    group.items.sort((a,b)=>group.key==='examples'? b.time-a.time : a.time-b.time)
  }
  return [...groups.values()].sort((a,b)=>b.date-a.date)
}

export function firstCoverage(chunk, revisions) {
  return revisions.find(r=>r.endMs>=chunk.endMs && r.startMs<chunk.endMs && r.atMs>=chunk.atMs)
}

function table(headers,rows) {
  const wrapper=element('div','','scrollTable')
  const t=document.createElement('table')
  const head=t.createTHead().insertRow()
  for (const h of headers) head.append(element('th',h))
  const body=t.createTBody()
  for (const cells of rows) {
    const tr=body.insertRow()
    for (const value of cells) tr.insertCell().append(value)
  }
  wrapper.append(t)
  return wrapper
}

export function analysis(info, url, pauseOthers) {
  const detail=element('details','','analysis')
  detail.append(element('summary','Timing & transcript history'))
  const stats=element('div','','stats')
  for(const [name,value] of [['First text',info.firstMs],['Finish wait',info.finishMs],['Start to final',info.finalMs]]) {
    const block=element('div',name)
    block.append(element('b',ms(value)))
    stats.append(block)
  }
  detail.append(stats)
  if (info.fallback) detail.append(element('p','Full-file fallback · Mac processing '+ms(info.processMs)))
  if (!info.chunks && !info.revisions) {
    detail.append(element('p','No streaming trace was saved for this clip.'))
    return detail
  }
  detail.ontoggle = async ()=>{
    if (!detail.open) return
    detail.ontoggle=null
    try {
      const response=await fetch(url+'?trace')
      const {chunks=[],requests=[],revisions=[]}=await response.json()
      const player=document.createElement('audio')
      player.controls=true
      player.hidden=true
      let source
      const slice=async part=>{
        source ||= await fetch(url).then(r=>r.arrayBuffer())
        const samples=new Int16Array(source,44)
        return wav([samples.subarray(part.startMs*16,part.endMs*16)])
      }
      const benchmark=part=>{
        const button=element('button','Time alone','playPart')
        button.onclick=async()=>{
          button.disabled=true
          button.textContent='Running…'
          try {
            const result=await postAudio('transcribe',await slice(part))
            button.textContent=ms(result.processMs)+' · '+(result.text||'No text')
          } catch { button.textContent='Retry' }
          finally { button.disabled=false }
        }
        return button
      }
      const play=part=>{
        if (!Number.isFinite(part.endMs) || part.endMs<=part.startMs) return '—'
        const button=element('button','▶ '+interval(part),'playPart')
        button.onclick=async()=>{
          pauseOthers()
          const piece=await slice(part)
          if (player.src) URL.revokeObjectURL(player.src)
          player.src=URL.createObjectURL(piece)
          player.hidden=false
          await player.play()
        }
        return button
      }
      player.onplay=()=>pauseOthers(player)
      player.onended=()=>URL.revokeObjectURL(player.src)
      detail.dispose=()=>{if(player.src) URL.revokeObjectURL(player.src)}
      detail.append(element('p','First text and final are elapsed times on the receiving browser. Finish wait measures how long the Mac took to flush and close the recognizer after the last input.'), player)
      detail.append(element('h4','Transcript revisions · '+revisions.length))
      detail.append(element('p','Times start when the Mac opens the stream. Play the audio range Apple reported for each revision. Text includes prior finalized words.'))
      detail.append(table(['At','Result','Audio','Transcript'],revisions.map(r=>[
        sec(r.atMs),r.final===true?'Final':r.final===false?'Partial':'Update',play(r),r.text || '—'
      ])))
      const blocks=element('details','','blocks')
      blocks.append(element('summary','Audio chunks · '+chunks.length))
      blocks.append(element('p','Play any input chunk. Sent is relative to the browser starting the clip. Request includes localhost transport. Result lag runs from Mac submission to the first Apple result covering the chunk’s end. It includes waiting for context, not just compute. A dash means no range covered that point.'))
      blocks.append(element('p','Time alone runs a separate Mac transcription for just that chunk. It includes starting the helper and has no surrounding speech.'))
      blocks.append(table(['Audio','Sent','Request','Result lag','Standalone'],chunks.map((part,i)=>{
        const r=firstCoverage(part,revisions)
        return [play(part),ms(requests[i]?.sentMs),ms(requests[i]?.roundTripMs),ms(r?.atMs-part.atMs),benchmark(part)]
      })))
      detail.append(blocks)
    } catch { detail.append(element('p','Unable to load timing details. Refresh to retry.')) }
  }
  return detail
}
