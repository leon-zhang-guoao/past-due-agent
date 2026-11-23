import type { SandboxExecutor } from "@open-managed-agents/sandbox";
import type { EnvironmentWorkData, PolledEnvironmentWork } from "@open-managed-agents/execution-plane";
import { dirname } from "node:path";

type OutputExecutor = Pick<SandboxExecutor, "execChecked">;

/** Reserved for host-initiated inventory work; never accepted as a user path. */
export const OUTPUT_INVENTORY_PATH = "__oma_inventory__";

export interface SandboxOutputEntry { relative_path: string; size_bytes: number; fingerprint?: string; error?: string }

const OPEN_DIRECTORY = `
def open_root(root,workspace):
  flags=os.O_RDONLY|os.O_NOFOLLOW|os.O_DIRECTORY
  if not workspace: return os.open(root,flags)
  fd=os.open('/',flags)
  try:
    for part in root.split('/')[1:]:
      child=os.open(part,flags,dir_fd=fd)
      os.close(fd)
      fd=child
    return fd
  except:
    os.close(fd)
    raise
`;

const INVENTORY_SCRIPT = `
import json,os,stat,sys
${OPEN_DIRECTORY}
root,limit,workspace=sys.argv[1],int(sys.argv[2]),sys.argv[3]=='1'
try: rootfd=open_root(root,workspace)
except FileNotFoundError:
  print('[]')
  sys.exit(0)
entries=[]
visited=0
try:
  def scan(fd,prefix):
    global visited
    with os.scandir(fd) as names:
      for item in names:
        visited+=1
        if visited>limit*2: raise ValueError('output inventory exceeds scan limit')
        if item.name.startswith('.oma-collect-'): continue
        path=prefix+item.name
        if workspace and (item.name.startswith('.') or item.name in ('node_modules','__pycache__') or path in ('session/uploads','session/resources')): continue
        info=item.stat(follow_symlinks=False)
        if stat.S_ISDIR(info.st_mode):
          child=os.open(item.name,os.O_RDONLY|os.O_NOFOLLOW|os.O_DIRECTORY,dir_fd=fd)
          try: scan(child,path+'/')
          finally: os.close(child)
        else:
          row={'relative_path':path,'size_bytes':0}
          if stat.S_ISREG(info.st_mode):
            row['size_bytes']=info.st_size
            if workspace: row['fingerprint']=f'{info.st_dev}:{info.st_ino}:{info.st_size}:{info.st_mtime_ns}:{info.st_ctime_ns}'
          else: row['error']='not a regular file'
          entries.append(row)
        if len(entries)>limit: raise ValueError('output inventory exceeds entry limit')
  scan(rootfd,'')
finally: os.close(rootfd)
print(json.dumps(entries,sort_keys=True))
`;

const SNAPSHOT_SCRIPT = `
import hashlib,json,os,stat,sys,tempfile
${OPEN_DIRECTORY}
root,relative,limit,expected,workspace=sys.argv[1],sys.argv[2],int(sys.argv[3]),sys.argv[4],sys.argv[5]=='1'
parts=relative.split('/')
if not parts or any(p in ('','.','..') for p in parts): raise ValueError('invalid output path')
flags=os.O_RDONLY|os.O_NOFOLLOW
rootfd=open_root(root,workspace)
parent=rootfd
tmp=None
success=False
try:
  for part in parts[:-1]:
    child=os.open(part,flags|os.O_DIRECTORY,dir_fd=parent)
    if parent!=rootfd: os.close(parent)
    parent=child
  fd=os.open(parts[-1],flags|os.O_NONBLOCK,dir_fd=parent)
  try:
    before=os.fstat(fd)
    if not stat.S_ISREG(before.st_mode): raise ValueError('output must be a regular file')
    fingerprint=f'{before.st_dev}:{before.st_ino}:{before.st_size}:{before.st_mtime_ns}:{before.st_ctime_ns}'
    if expected and fingerprint!=expected: raise ValueError('File changed since this turn; browse again or collect by path')
    if before.st_size>limit: raise ValueError('output exceeds byte limit')
    tempfd,tmp=tempfile.mkstemp(prefix='.oma-collect-',dir=root)
    digest=hashlib.sha256()
    size=0
    with os.fdopen(tempfd,'wb') as out:
      while True:
        block=os.read(fd,65536)
        if not block: break
        size+=len(block)
        if size>limit: raise ValueError('output exceeds byte limit')
        out.write(block)
        digest.update(block)
      out.flush()
      os.fsync(out.fileno())
    after=os.fstat(fd)
    current=os.stat(parts[-1],dir_fd=parent,follow_symlinks=False)
    identity=lambda s:(s.st_dev,s.st_ino,s.st_size,s.st_mtime_ns,s.st_ctime_ns)
    if identity(before)!=identity(after) or identity(after)!=identity(current) or size!=before.st_size:
      raise ValueError('output changed during collection')
    print(json.dumps({'snapshot':tmp,'size':size,'sha256':digest.hexdigest()}))
    success=True
  finally: os.close(fd)
finally:
  if tmp and not success:
    try: os.unlink(tmp)
    except FileNotFoundError: pass
  if parent!=rootfd: os.close(parent)
  os.close(rootfd)
`;

const BUNDLE_SCRIPT = String.raw`
import hashlib,json,os,re,stat,sys,tempfile,zipfile
${OPEN_DIRECTORY}
root,raw,limit=sys.argv[1],sys.argv[2],int(sys.argv[3])
plan=json.loads(raw)
max_files=plan['max_files']
flags=os.O_RDONLY|os.O_NOFOLLOW
def safe_path(path):
  return 0<len(path)<=512 and not re.search(r'[\\:\x00-\x1f\x7f]',path) and all(
    p and not p.startswith('.') and not p.endswith((' ','.')) and p not in ('node_modules','__pycache__')
    for p in path.split('/'))
def workspace_path(path):
  return safe_path(path) and not re.match(r'^session/(uploads|resources)(/|$)',path)
def identity(info):
  return (info.st_dev,info.st_ino,info.st_size,info.st_mtime_ns,info.st_ctime_ns)
def open_at(fd,path,final_flags):
  parent=os.dup(fd)
  try:
    parts=path.split('/')
    for part in parts[:-1]:
      child=os.open(part,flags|os.O_DIRECTORY,dir_fd=parent)
      os.close(parent)
      parent=child
    return os.open(parts[-1],flags|final_flags,dir_fd=parent)
  finally:
    os.close(parent)
def check_path(path):
  if not workspace_path(path): raise ValueError('unsafe Bundle workspace path')
members=[]
directories=[]
visited=0
def scan(fd,prefix,workspace_prefix):
  global visited
  directories.append((workspace_prefix,identity(os.fstat(fd))))
  with os.scandir(fd) as items:
    for item in items:
      visited+=1
      if visited>max_files*4: raise ValueError('Bundle directory exceeds scan limit')
      member=prefix+item.name
      path=workspace_prefix+'/'+item.name
      check_path(path)
      if not safe_path(member): raise ValueError('unsafe Bundle member path')
      info=item.stat(follow_symlinks=False)
      if stat.S_ISDIR(info.st_mode):
        child=os.open(item.name,flags|os.O_DIRECTORY,dir_fd=fd)
        try: scan(child,member+'/',path)
        finally: os.close(child)
      elif stat.S_ISREG(info.st_mode):
        members.append((member,path,identity(info)))
        if len(members)>max_files: raise ValueError('Bundle exceeds file count limit')
      else: raise ValueError('Bundle members must be regular files')
rootfd=open_root(root,True)
tmp=None
success=False
try:
  if 'directory' in plan:
    directory=plan['directory']
    check_path(directory)
    folder=open_at(rootfd,directory,os.O_DIRECTORY)
    try: scan(folder,'',directory)
    finally: os.close(folder)
  else:
    for path in plan['members']:
      check_path(path)
      fd=open_at(rootfd,path,os.O_NONBLOCK)
      try:
        info=os.fstat(fd)
        if not stat.S_ISREG(info.st_mode): raise ValueError('Bundle members must be regular files')
        members.append((path,path,identity(info)))
      finally: os.close(fd)
  if not members or len(members)>max_files: raise ValueError('Bundle must contain a bounded, nonempty set of files')
  names=[name for name,_,_ in members]
  folded={name.lower() for name in names}
  if len(folded)!=len(names): raise ValueError('duplicate Bundle member path')
  for name in folded:
    parts=name.split('/')
    if any('/'.join(parts[:i]) in folded for i in range(1,len(parts))):
      raise ValueError('conflicting Bundle member paths')
  entry=plan.get('entry_path')
  if entry is not None and (not entry.lower().endswith(('.html','.htm')) or entry not in names):
    raise ValueError('Bundle HTML entry must be a member')
  tempfd,tmp=tempfile.mkstemp(prefix='.oma-collect-',dir=root)
  manifest=[]
  checked=[]
  total=0
  with os.fdopen(tempfd,'w+b') as out:
    with zipfile.ZipFile(out,'w',compression=zipfile.ZIP_STORED) as archive:
      for member,path,expected in sorted(members):
        fd=open_at(rootfd,path,os.O_NONBLOCK)
        try:
          before=os.fstat(fd)
          if not stat.S_ISREG(before.st_mode): raise ValueError('Bundle members must be regular files')
          original=identity(before)
          if expected and original!=expected: raise ValueError('Bundle member changed during collection')
          if total+before.st_size>limit: raise ValueError('Bundle exceeds byte limit')
          size=0
          with archive.open(zipfile.ZipInfo(member),'w') as dest:
            while True:
              block=os.read(fd,65536)
              if not block: break
              size+=len(block)
              if size>before.st_size or out.tell()+len(block)>limit:
                raise ValueError('Bundle member changed or archive exceeds byte limit')
              dest.write(block)
          if size!=before.st_size or identity(os.fstat(fd))!=original:
            raise ValueError('Bundle member changed during collection')
          total+=size
          checked.append((path,original))
          manifest.append({'path':member,'size_bytes':size})
        finally: os.close(fd)
    size=out.tell()
    if size>limit: raise ValueError('Bundle archive exceeds byte limit')
    digest=hashlib.sha256()
    out.seek(0)
    while True:
      block=out.read(65536)
      if not block: break
      digest.update(block)
    out.flush()
    os.fsync(out.fileno())
  current_root=open_root(root,True)
  try:
    for path,original in checked+directories:
      fd=open_at(current_root,path,os.O_NONBLOCK)
      try:
        if identity(os.fstat(fd))!=original: raise ValueError('Bundle changed during collection')
      finally: os.close(fd)
  finally: os.close(current_root)
  bundle={'members':manifest}
  if entry is not None: bundle['entry_path']=entry
  print(json.dumps({'snapshot':tmp,'size':size,'sha256':digest.hexdigest(),'bundle':bundle},ensure_ascii=False))
  success=True
finally:
  if tmp and not success:
    try: os.unlink(tmp)
    except FileNotFoundError: pass
  os.close(rootfd)
`;

const CHUNK_SCRIPT = `
import base64,os,sys
path,offset,length=sys.argv[1],int(sys.argv[2]),int(sys.argv[3])
fd=os.open(path,os.O_RDONLY|os.O_NOFOLLOW)
try:
  os.lseek(fd,offset,os.SEEK_SET)
  sys.stdout.write(base64.b64encode(os.read(fd,length)).decode('ascii'))
finally: os.close(fd)
`;

function quote(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

function python(script: string, ...args: string[]): string {
  const wrapper = `import base64,json,sys
try:
  exec(base64.b64decode(sys.argv.pop(1)).decode('utf8'))
except Exception as error:
  print(json.dumps({'oma_error':str(error)}))`;
  return `python3 -c ${quote(wrapper)} ${quote(Buffer.from(script).toString("base64"))} ${args.map(quote).join(" ")}`;
}

export function isWorkspaceOutputPath(path: string): boolean {
  return path.length > 0 && path.length <= 512 && !/[\\\x00-\x1f\x7f]/.test(path)
    && path.split("/").every((part) => part.length > 0 && !part.startsWith(".") && part !== "node_modules" && part !== "__pycache__")
    && path !== OUTPUT_INVENTORY_PATH && !/^session\/(uploads|resources)(\/|$)/.test(path);
}

export async function listSandboxOutputs(input: { executor: OutputExecutor; root: string; maxEntries: number; workspace?: boolean; signal?: AbortSignal }): Promise<SandboxOutputEntry[]> {
  if (!input.executor.execChecked || !Number.isSafeInteger(input.maxEntries) || input.maxEntries < 1 || input.maxEntries > 10_000) throw new Error("invalid output inventory limit");
  const raw = await input.executor.execChecked(python(INVENTORY_SCRIPT, input.root, String(input.maxEntries), input.workspace ? "1" : "0"), { timeoutMs: 30_000, signal: input.signal });
  const entries = JSON.parse(raw.trim()) as SandboxOutputEntry[] | { oma_error?: string };
  if (!Array.isArray(entries)) throw new Error(entries.oma_error ?? "invalid output inventory");
  if (entries.length > input.maxEntries || entries.some((row) => typeof row.relative_path !== "string" || !Number.isSafeInteger(row.size_bytes) || row.size_bytes < 0)) throw new Error("invalid output inventory");
  return entries.sort((a,b) => a.relative_path.localeCompare(b.relative_path));
}

export async function prepareSandboxOutput(input: {
  executor: OutputExecutor;
  root: string;
  relativePath: string;
  maxBytes: number;
  fingerprint?: string;
  bundlePlan?: { name: string; directory?: string; members?: string[]; entry_path?: string; max_files: number };
  workspace?: boolean;
  signal?: AbortSignal;
}): Promise<{ snapshot: string; size: number; sha256: string; bundle?: { members: Array<{ path: string; size_bytes: number }>; entry_path?: string } }> {
  if (!input.executor.execChecked) throw new Error("sandbox runtime does not support checked output collection");
  if (!Number.isSafeInteger(input.maxBytes) || input.maxBytes < 1) throw new Error("invalid output byte limit");
  if (input.bundlePlan && (!input.workspace || input.bundlePlan.name !== input.relativePath ||
      !Number.isSafeInteger(input.bundlePlan.max_files) || input.bundlePlan.max_files < 1 || input.bundlePlan.max_files > 100 ||
      Boolean(input.bundlePlan.directory) === Array.isArray(input.bundlePlan.members))) throw new Error("Invalid Bundle work plan");
  const command = input.bundlePlan
    ? python(BUNDLE_SCRIPT, input.root, JSON.stringify(input.bundlePlan), String(input.maxBytes))
    : python(SNAPSHOT_SCRIPT, input.root, input.relativePath, String(input.maxBytes), input.fingerprint ?? "", input.workspace ? "1" : "0");
  const text = await input.executor.execChecked(command, { timeoutMs: 30_000, signal: input.signal });
  const row = JSON.parse(text.trim()) as Awaited<ReturnType<typeof prepareSandboxOutput>> & { oma_error?: string };
  if (row.oma_error) throw new Error(row.oma_error);
  if (!row.snapshot.startsWith(`${input.root.replace(/\/+$/, "")}/.oma-collect-`) ||
      !Number.isSafeInteger(row.size) || row.size < 0 || row.size > input.maxBytes ||
      !/^[a-f0-9]{64}$/.test(row.sha256)) throw new Error("sandbox returned invalid output metadata");
  return row;
}

export async function readSandboxOutputChunk(input: {
  executor: OutputExecutor; snapshot: string; offset: number; length: number; signal?: AbortSignal;
}): Promise<Uint8Array> {
  if (!input.executor.execChecked || input.length < 1 || input.length > 64 * 1024) throw new Error("invalid output chunk request");
  const encoded = await input.executor.execChecked(python(CHUNK_SCRIPT, input.snapshot, String(input.offset), String(input.length)), { timeoutMs: 30_000, signal: input.signal });
  if (encoded.trim().startsWith("{")) {
    const error = JSON.parse(encoded.trim()) as { oma_error?: string };
    throw new Error(error.oma_error ?? "sandbox returned invalid output chunk");
  }
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(encoded.trim())) throw new Error("sandbox returned invalid output chunk");
  const bytes = Buffer.from(encoded.trim(), "base64");
  if (bytes.length !== input.length) throw new Error("sandbox returned truncated output chunk");
  return new Uint8Array(bytes);
}

export async function removeSandboxOutputSnapshot(executor: OutputExecutor, snapshot: string): Promise<void> {
  await executor.execChecked?.(`rm -f -- ${quote(snapshot)}`, { timeoutMs: 10_000 }).catch(() => undefined);
}

/** Shared bounded worker transfer for OpenShell and OpenSandbox. */
export async function collectSandboxOutput(input: {
  executor: OutputExecutor;
  root: string;
  maxBytes: number;
  work: PolledEnvironmentWork & { data: Extract<EnvironmentWorkData, { type: "sandbox.collect_output" }> };
  workerId: string;
  workerName: string;
  environmentKey: string;
  controlPlaneUrl: string;
  signal: AbortSignal;
}): Promise<string> {
  const workspace = input.work.metadata["oma.output.scope"] === "workspace";
  const root = workspace ? dirname(input.root) : input.root;
  const relativePath = input.work.data.relative_path;
  if (workspace && (!root.startsWith("/") || root === "/" || root.split("/").some((part) => part === "." || part === ".."))) {
    throw new Error("Workspace output collection requires an absolute sandbox work directory");
  }
  if (relativePath === OUTPUT_INVENTORY_PATH) {
    return JSON.stringify(await listSandboxOutputs({ executor: input.executor, root, maxEntries: workspace ? 1_000 : 10_000, workspace, signal: input.signal }));
  }
  if (workspace && !isWorkspaceOutputPath(relativePath)) throw new Error("Invalid workspace output path");
  const bundle = input.work.metadata["oma.output.bundle"];
  const limit = input.work.metadata["oma.output.max_bytes"];
  const maxBytes = bundle && limit !== undefined ? Math.min(input.maxBytes, Number(limit)) : input.maxBytes;
  const snapshot = await prepareSandboxOutput({ executor: input.executor, root, relativePath, maxBytes, workspace,
    fingerprint: input.work.metadata["oma.output.fingerprint"], bundlePlan: bundle ? JSON.parse(bundle) : undefined, signal: input.signal });
  const base = `${input.controlPlaneUrl.replace(/\/+$/, "")}/v1/environments/${encodeURIComponent(input.work.environment_id)}/work/${encodeURIComponent(input.work.id)}/artifact`;
  const request = async (path: string, method: "POST" | "PUT", body?: string | Uint8Array, extra: Record<string, string> = {}) => {
    if (input.signal.aborted) throw new Error("Output collection interrupted");
    const headers = new Headers({ ...extra, "oma-lease-epoch": String(input.work.lease_epoch) });
    headers.set("x-api-key", input.environmentKey);
    headers.set("anthropic-worker-id", input.workerId);
    headers.set("oma-worker-name", input.workerName);
    headers.set("anthropic-version", "2023-06-01");
    headers.set("anthropic-beta", "managed-agents-2026-04-01");
    headers.set("connection", "close");
    const response = await fetchWorkerTransfer(`${base}/${path}`, { method, headers, body: body as RequestInit["body"], signal: input.signal });
    if (!response.ok) throw new Error(`Output ${path} failed (${response.status}): ${(await response.text()).slice(0, 500)}`);
    return response.json() as Promise<{ offset?: number; id?: string }>;
  };
  try {
    await request("begin", "POST", JSON.stringify({ size: snapshot.size, sha256: snapshot.sha256, bundle: snapshot.bundle }), { "content-type": "application/json" });
    for (let offset = 0; offset < snapshot.size;) {
      const length = Math.min(64 * 1024, snapshot.size - offset);
      const bytes = await readSandboxOutputChunk({ executor: input.executor, snapshot: snapshot.snapshot, offset, length, signal: input.signal });
      const result = await request("chunk", "PUT", bytes, { "content-type": "application/octet-stream", "content-length": String(bytes.length), "oma-chunk-offset": String(offset) });
      if (result.offset !== offset + length) throw new Error("Output chunk acknowledgement mismatch");
      offset += length;
    }
    const result = await request("complete", "POST");
    if (!result.id || !/^artifact-[a-f0-9]{64}$/.test(result.id)) throw new Error("Invalid artifact completion response");
    return result.id;
  } finally {
    await removeSandboxOutputSnapshot(input.executor, snapshot.snapshot);
  }
}

async function fetchWorkerTransfer(url: string, init: RequestInit): Promise<Response> {
  try {
    return await fetch(url, init);
  } catch (error) {
    if (init.signal?.aborted || !(error instanceof Error) || error.message !== "fetch failed") throw error;
    const cause = (error as Error & { cause?: unknown }).cause;
    const code = cause instanceof Error ? (cause as Error & { code?: unknown }).code : undefined;
    if (code !== "UND_ERR_SOCKET" && code !== "ECONNRESET" && code !== "EPIPE" && code !== "ETIMEDOUT") throw error;
    return fetch(url, init);
  }
}
