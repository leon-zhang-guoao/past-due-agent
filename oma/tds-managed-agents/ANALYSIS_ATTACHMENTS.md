# SessionDetail 消息附件和 Resources/Files UI 分析

**分析日期**: 2026-07-02  
**涉及文件**:
- `apps/console/src/pages/SessionDetail.tsx` (lines 1229-1262)
- `apps/console/src/components/ai-elements/prompt-input.tsx` (1463 lines)
- `apps/console/src/pages/session-detail/Panels.tsx` (200 lines)
- `packages/http-routes/src/sessions/index.ts` (1327 lines)

---

## 执行摘要

### 当前状态
✅ **消息附件**: 仅支持图像（`accept="image/*"`）  
❌ **Resources/Files UI**: 无 UI 上传，仅读取 API（`GET /v1/sessions/:id/outputs`）  
📋 **API 能力**: 支持多种资源类型和文件大小限制

### 关键发现
1. **PromptInput 组件**已能支持任意文件类型，仅通过 `accept` 参数限制
2. **AI SDK FileUIPart 类型**无特定格式限制，支持任意 MIME 类型和 Data URL
3. **SessionDetail 硬编码 `accept="image/*"`** — 可轻松扩展
4. **Resources API 已实现** — 支持文件绑定，但 Console UI 缺失上传界面

---

## 详细分析

### 1. 消息附件能力 (PromptInput)

#### 当前实现
```tsx
// apps/console/src/pages/SessionDetail.tsx, line 1229-1234
<PromptInput
  accept="image/*"                    // ← 限制为图像
  multiple
  maxFiles={10}
  maxFileSize={25 * 1024 * 1024}     // 25MB/文件
  onError={(err) => toast.error(err.message)}
  globalDrop
  onSubmit={async ({ text, files }) => { ... }}
>
```

#### 文件验证逻辑 (prompt-input.tsx)
**行 555-576**: `matchesAccept()` 函数
```typescript
const matchesAccept = useCallback(
  (f: File) => {
    if (!accept || accept.trim() === "") {
      return true;  // ← 若无 accept，接受所有文件
    }
    
    const patterns = accept
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    
    return patterns.some((pattern) => {
      if (pattern.endsWith("/*")) {
        const prefix = pattern.slice(0, -1);
        return f.type.startsWith(prefix);  // e.g., "image/" 前缀匹配
      }
      return f.type === pattern;            // 精确匹配
    });
  },
  [accept]
);
```

**关键点**:
- ✅ 支持通配符: `"image/*"`, `"application/*"`, `"*/*"` (接受所有)
- ✅ 支持精确 MIME 类型: `"application/pdf"`, `"text/plain"`
- ✅ 支持多个: `"image/*,application/pdf,text/*"`
- ✅ 支持拖放和点击: `globalDrop={true}` 已启用

#### AI SDK FileUIPart 类型 (ai package)
```typescript
// node_modules/ai/dist/index.d.ts, lines 1745-1765
type FileUIPart = {
  type: 'file';
  mediaType: string;           // ← 任意 MIME 类型（无限制）
  filename?: string;
  url: string;                 // ← Data URL 或 HTTP URL
  providerMetadata?: ProviderMetadata;
};
```

**设计特点**:
- 不对 `mediaType` 施加限制（由客户端/模型决定支持的格式）
- 支持 Data URL（客户端转换）和外部 URL
- 配套 `SourceDocumentUIPart` 用于参考文献

#### 文件处理流程
```
用户选择文件 → matchesAccept() 验证 → 转换为 blob URL
  → FileUIPart { filename, mediaType, url, ... }
  → 发送到 send(text, rawFiles)
  → POST /v1/sessions/:id/events 作为 user.message ContentBlock
```

---

### 2. Resources/Files 面板分析

#### 当前 UI (FilesPanel - Panels.tsx)
```tsx
// 行 121-143: FilesPanel
// - 显示已完成的文件列表 (agent 写入的 /mnt/session/outputs/)
// - 只读：下载链接 + 元数据
// - API: GET /v1/sessions/:id/outputs

export function FilesPanel({
  sessionId,
  onClose,
}: {
  sessionId: string;
  onClose: () => void;
}) {
  const { api } = useApi();
  const [files, setFiles] = useState<SessionOutputFile[] | null>(null);
  
  useEffect(() => {
    api<{ data: SessionOutputFile[]; has_more: boolean }>(
      `/v1/sessions/${sessionId}/outputs`,  // ← 仅读取
    )
      .then((d) => setFiles(d.data ?? []))
      .catch((e) => setErr(e instanceof Error ? e.message : String(e)));
  }, [sessionId]);
  
  // 渲染文件列表，带下载链接
}
```

**限制**:
- ❌ 无上传功能
- ✅ 显示已生成的文件（agent 输出）
- ✅ 支持下载

#### Resources API (sessions/index.ts)

**POST /v1/sessions/:id/resources** (行 1010-1062)
```
请求体:
{
  "type": "file" | "memory_store" | "github_repository" | "env" | "env_secret",
  "file_id": string,           // 对于 type=file
  "memory_store_id": string    // 对于 type=memory_store
}

约束:
- 最多 8 个 memory_store 资源
- 不重复绑定相同的 memory_store_id
```

**GET /v1/sessions/:id/resources** (行 1064-1075)
```
返回已绑定资源列表，包含 file_id、type 等
```

**DELETE /v1/sessions/:id/resources/:resource_id** (行 1111-1125)
```
移除已绑定资源
```

---

### 3. 文件上传流程

#### 方案 A: 消息附件（图片→任意文件）
**当前流程**:
1. 用户在聊天中点击 + 或拖放
2. 限制: `accept="image/*"` → 仅图像
3. 文件→blob URL→FileUIPart
4. POST user.message 到会话

**扩展路径**:
```tsx
// 修改 SessionDetail.tsx 行 1230
- accept="image/*"
+ accept="image/*,application/pdf,text/plain,application/msword"
// 或
+ accept=""  // 接受所有文件

// 如需文件预览，可在 PromptInput 中添加:
// - PDF: pdfjs-dist 或简单的 <embed>
// - 文档: react-file-viewer 或 office365-viewer
// - 代码: Prism.js or 内置 <CodeBlock>
```

**限制**:
- 消息附件通过 user.message ContentBlock 发送
- 需要 AI 模型支持该格式（Claude 支持文本、图像、PDF、文档）

#### 方案 B: Resources UI 上传（缺失）
**当前 API**:
```
POST /v1/sessions/:id/resources
  { type: "file", file_id: "file_abc123" }
```
需要 `file_id` 已存在。缺失上传端点。

**缺失的步骤**:
1. ❌ 无 `POST /v1/files` 上传前端交互
2. ❌ FilesPanel 无上传按钮
3. ✅ 后端 API 存在但需要前端补充

---

## 推荐方案

### 快速赢：扩展消息附件（3 小时）
**优点**:
- 低风险：仅修改 `accept` 参数
- 立即可用：现有流程完整
- UX 清晰：附件在消息中可见

**变更**:
```tsx
// SessionDetail.tsx 行 1230
accept="image/*,application/pdf,text/*,application/vnd.ms-excel,application/vnd.openxmlformats-officedocument.wordprocessingml.document"

// 可选: 更新 placeholder 帮助文本
placeholder="Send a message…  (drag images, PDFs, or documents)"
```

**验证**:
- ✅ 本地测试：拖放 PDF/TXT/DOCX
- ✅ 发送消息确认附件传递
- ✅ 验证 agent 收到 FileUIPart

---

### 中期投资：Resources UI 上传 (8 小时)

**前提**:
1. 实现 `POST /v1/files/upload` 端点（multipart/form-data）  
   *参考*: `apps/main-node/src/routes/skills.ts` (Phase 1 zip upload)
2. 返回 `{ file_id, filename, mediaType, sizeBytes }`

**UI 变更** (Panels.tsx):
```tsx
// 在 FilesPanel 顶部添加上传部分
<UploadFilesSection 
  sessionId={sessionId}
  onUploadComplete={() => refetch()}
/>

// 实现:
function UploadFilesSection({ sessionId, onUploadComplete }) {
  const [uploading, setUploading] = useState(false);
  
  const handleDrop = async (files: FileList) => {
    setUploading(true);
    for (const file of files) {
      const fd = new FormData();
      fd.append("file", file);
      
      const resp = await fetch("/v1/files/upload", {
        method: "POST",
        body: fd,
      });
      const { file_id } = await resp.json();
      
      // 立即绑定到会话
      await api(`/v1/sessions/${sessionId}/resources`, {
        method: "POST",
        body: { type: "file", file_id },
      });
    }
    setUploading(false);
    onUploadComplete();
  };
  
  return (
    <div className="border-b p-4">
      <DropZone onDrop={handleDrop} disabled={uploading} />
    </div>
  );
}
```

**支持的文件类型** (建议):
- 图像: `image/*`
- 文档: `application/pdf`, `.docx`, `.xlsx`
- 代码: `text/*`, `application/json`
- 其他: 由会话代理决定

---

## 核心问题答案

### Q1: SessionDetail 消息输入支持多文件类型吗？
**A**: ✅ **是的，完全支持**。
- PromptInput 组件已实现完整的多文件验证
- `accept` 参数可轻松扩展（当前硬编码为 `"image/*"`）
- AI SDK FileUIPart 无格式限制

### Q2: 应该扩展消息附件还是构建 Resources UI？
**A**: **两者都做，分阶段**：
1. **优先** (今天): 扩展 `accept` → 支持 PDF/文档
2. **后续** (下周): Resources UI → 上传和版本管理

### Q3: Resources/Files 能否有 UI 上传？
**A**: ✅ **是的，但需要后端支持**。
- 后端 `POST /v1/sessions/:id/resources` API 已存在
- 缺失: `POST /v1/files/upload` 端点
- UI: 可参考 Phase 1 技能上传或 Console 文件管理

---

## 实施清单

### Phase 4A: 消息附件扩展（3 小时）
- [ ] 修改 SessionDetail.tsx `accept` 参数
- [ ] 更新 placeholder 提示文本
- [ ] 本地测试多文件类型
- [ ] 验证 agent 收到消息附件
- [ ] 更新 CHANGELOG

### Phase 4B: Resources 上传 API（6 小时）
- [ ] 实现 `POST /v1/files/upload` 在 main-node
- [ ] 集成文件存储 (本地 FS 或 R2)
- [ ] 添加文件验证 (大小、类型、名称)
- [ ] 编写端到端测试

### Phase 4C: Resources UI 组件（2 小时）
- [ ] 创建 `<UploadFilesSection>` 组件
- [ ] 拖放上传集成
- [ ] 上传进度条
- [ ] 错误处理和用户反馈

---

## 文件修改预计

| 文件 | 行数 | 改动 | 影响 |
|------|------|------|------|
| SessionDetail.tsx | 1230 | 修改 `accept` 参数 | 低 — 一行改动 |
| prompt-input.tsx | 无 | 无 — 已支持 | 0 |
| Panels.tsx | 新增 | UploadFilesSection | 中 — 新功能 |
| main-node/routes | 新增 | POST /v1/files/upload | 中 — 参考 skills.ts |

---

## 相关代码引用

**PromptInput 文件验证**:
- `apps/console/src/components/ai-elements/prompt-input.tsx:555-576` — matchesAccept()

**消息发送流程**:
- `apps/console/src/pages/SessionDetail.tsx:1236-1246` — send(text, files)

**Resources API**:
- `packages/http-routes/src/sessions/index.ts:1010-1125` — POST/GET/DELETE resources

**技能上传参考** (Phase 1):
- `apps/main-node/src/routes/skills.ts` — POST /v1/skills/upload

---

## 后续行动

**用户决策**:
1. 立即展开 Phase 4A（消息附件）？
2. 同时启动 Phase 4B（Resources 上传）？
3. 需要优先级排列或依赖关系澄清？

**会议议题**:
- [ ] 确认支持的文件类型白名单
- [ ] Resources 文件的生命周期策略
- [ ] 大文件处理 (>100MB) 方案
- [ ] 是否需要文件预览?
