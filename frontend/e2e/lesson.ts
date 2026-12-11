import { execFileSync } from 'node:child_process'
import { mkdirSync } from 'node:fs'

// 8 s test lesson: silence, tone ("speech"), a 1.5 s pause, tone, silence; the picture is dark from 4 s.
// No transcript: rule cuts + render only.
export function makeLesson(name = 'lesson'): string { // own file per spec: specs run in parallel
  mkdirSync('e2e/.tmp', { recursive: true })
  const out = `e2e/.tmp/${name}.mp4`
  const tone = 'if(between(t\\,1.5\\,3.5)+between(t\\,5\\,7)\\,0.4*sin(2*PI*330*t)\\,0)'
  execFileSync('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=25:duration=8',
    '-f', 'lavfi', '-i', `aevalsrc=${tone}:s=48000:d=8`, '-vf', "eq=brightness=-0.6:enable='gte(t,4)'", '-shortest', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', out])
  return out
}
