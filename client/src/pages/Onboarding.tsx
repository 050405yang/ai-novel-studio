import { useState } from 'react'
import { Check, KeyRound, Sparkles } from 'lucide-react'
import { ErrorMsg } from '../components/ErrorMsg'
import { apiFetch } from '../api'

interface OnboardingProps {
  onDone: () => void
  onSkip?: () => void
}

const STEPS = [
  { n: 1, label: '选择模型供应商' },
  { n: 2, label: '填写或导入凭证' },
  { n: 3, label: '连接测试并开始' }
] as const

const PROVIDER_HINTS: Record<string, string> = {
  'opencode-go': '推荐：从本机 opencode 订阅自动导入凭证，聚合 DeepSeek/GLM/GPT/Grok/Kimi，无需手动输入 Key。',
  deepseek: '官方直连，按量计费；需要填写 DeepSeek API Key。',
  siliconflow: '硅基流动 OpenAI 兼容接口；需要填写 SiliconFlow API Key。',
  openai: 'OpenAI 官方接口；需要填写 OpenAI API Key。',
  custom: '任意 OpenAI 兼容服务；需要填写 Base URL 与 API Key。'
}

export function Onboarding({ onDone, onSkip }: OnboardingProps): React.JSX.Element {
  const [step, setStep] = useState(1)
  const [apiKey, setApiKey] = useState('')
  // D160：默认选中与下拉「推荐」标签一致的项（OpenCode Go 网关）
  const [providerChoice, setProviderChoice] = useState('opencode-go')
  const [customUrl, setCustomUrl] = useState('')
  const [busy, setBusy] = useState(false)
  const [skipping, setSkipping] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const baseUrl =
    providerChoice === 'custom'
      ? customUrl.trim() || 'https://api.deepseek.com'
      : providerChoice === 'siliconflow'
        ? 'https://api.siliconflow.cn/v1'
        : providerChoice === 'openai'
          ? 'https://api.openai.com/v1'
          : 'https://api.deepseek.com'

  const saveAndTest = async (): Promise<void> => {
    setBusy(true)
    setError(null)
    try {
      // P9 D10：自定义 URL 非空时必须合法
      if (providerChoice === 'custom' && customUrl.trim()) {
        try {
          new URL(customUrl.trim())
        } catch {
          throw new Error('自定义地址不是合法的 URL（示例：https://your-provider/v1）')
        }
      }
      let providerId: number | null = null
      if (providerChoice === 'opencode-go') {
        // 一键：从本机 ~/.local/share/opencode/auth.json 导入 OpenCode Go 网关 key
        const imported = (await apiFetch('/settings/import-opencode', {
          method: 'POST',
          body: JSON.stringify({ provider: 'opencode-go' })
        })) as { id: number; name: string }
        providerId = imported.id
      } else {
        const list = (await apiFetch('/settings/providers')) as {
          providers: Array<{ id: number; name: string }>
        }
        if (list.providers.length > 0) {
          providerId = list.providers[0].id
          // P9 A5：空 key 不覆盖已有凭证
          if (apiKey.trim()) {
            await apiFetch(`/settings/providers/${providerId}`, {
              method: 'PATCH',
              body: JSON.stringify({ apiKey })
            })
          }
        } else {
          if (!apiKey.trim()) throw new Error('请先输入 API Key')
          const created = (await apiFetch('/settings/providers', {
            method: 'POST',
            body: JSON.stringify({ name: 'DeepSeek', baseUrl, apiKey })
          })) as { id: number }
          providerId = created.id
        }
      }
      const test = (await apiFetch('/settings/test-connection', {
        method: 'POST',
        body: JSON.stringify({ providerId, taskType: 'prose' })
      })) as { ok: boolean; reply: string }
      if (!test.ok) throw new Error('连接测试失败')
      setStep(3)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  const skip = async (): Promise<void> => {
    if (skipping) return
    setSkipping(true)
    setError(null)
    try {
      await apiFetch('/settings/onboarding/skip', { method: 'POST' })
      if (onSkip) onSkip()
      else onDone()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setSkipping(false)
    }
  }

  return (
    <div className="onboarding-shell">
      <div className="onboarding-backdrop" aria-hidden="true">
        <span className="onboarding-orb onboarding-orb-a" />
        <span className="onboarding-orb onboarding-orb-b" />
        <span className="onboarding-grid" />
      </div>
      <div className="onboarding-card">
        <div className="onboarding-brand">
          <span className="onboarding-brand-mark" aria-hidden="true"><Sparkles size={18} /></span>
          <div>
            <div className="onboarding-eyebrow">AI NOVEL STUDIO · 墨砚工作台</div>
            <h1 className="onboarding-title">欢迎使用 AI 小说创作工作台</h1>
            <p className="onboarding-sub">三步接入模型，或先跳过离线浏览书架与演示书。</p>
          </div>
        </div>

        <ol className="onboarding-steps" aria-label="配置步骤">
          {STEPS.map((s) => (
            <li key={s.n} className={`onboarding-step${step === s.n ? ' active' : ''}${step > s.n ? ' done' : ''}`}>
              <span className="onboarding-step-num">{step > s.n ? <Check size={12} /> : s.n}</span>
              <span>{s.label}</span>
            </li>
          ))}
        </ol>

        <div className="onboarding-body">
          {step === 1 && (
            <div className="col" style={{ gap: 14 }}>
              <div>
                <label htmlFor="onboarding-provider" className="onboarding-label">步骤 1 / 3：选择模型供应商</label>
                <select
                  id="onboarding-provider"
                  className="onboarding-select"
                  value={providerChoice}
                  onChange={(e) => setProviderChoice(e.target.value)}
                >
                  <option value="opencode-go">OpenCode Go 网关（推荐：一键聚合 DeepSeek/GLM/GPT/Grok/Kimi）</option>
                  <option value="deepseek">DeepSeek（官方直连）</option>
                  <option value="siliconflow">SiliconFlow（硅基流动）</option>
                  <option value="openai">OpenAI</option>
                  <option value="custom">自定义（OpenAI 兼容）</option>
                </select>
                <p className="onboarding-hint">{PROVIDER_HINTS[providerChoice]}</p>
                {providerChoice === 'custom' && (
                  <input
                    style={{ marginTop: 8, width: '100%' }}
                    placeholder="https://your-provider/v1"
                    value={customUrl}
                    onChange={(e) => setCustomUrl(e.target.value)}
                  />
                )}
              </div>
              {error && <ErrorMsg error={error} />}
              {/* D160：单一主 CTA（不再同时出现「下一步」与「先配置 API Key」两个重叠按钮） */}
              <div className="onboarding-actions">
                <button className="primary onboarding-primary" onClick={() => { setError(null); setStep(2) }}>
                  <KeyRound size={14} className="icon-gap" />
                  下一步：{providerChoice === 'opencode-go' ? '导入凭证' : '填写 API Key'}
                </button>
              </div>
            </div>
          )}

          {step === 2 && (
            <div className="col" style={{ gap: 14 }}>
              {providerChoice === 'opencode-go' ? (
                <div className="onboarding-note">
                  <strong>OpenCode Go 网关</strong>
                  <p>凭证将从本机 opencode 订阅（~/.local/share/opencode/auth.json）自动导入，无需手动输入 Key。</p>
                </div>
              ) : (
                <div>
                  <label htmlFor="onboarding-key" className="onboarding-label">步骤 2 / 3：输入 API Key（本地加密存储，仅存本机）</label>
                  <input
                    id="onboarding-key"
                    type="password"
                    className="onboarding-input"
                    placeholder="sk-..."
                    value={apiKey}
                    onChange={(e) => setApiKey(e.target.value)}
                  />
                </div>
              )}
              {error && <ErrorMsg error={error} />}
              <div className="onboarding-actions">
                <button onClick={() => { setError(null); setStep(1) }} disabled={busy}>上一步</button>
                <button
                  className="primary onboarding-primary"
                  disabled={busy || (providerChoice !== 'opencode-go' && !apiKey.trim())}
                  onClick={() => void saveAndTest()}
                >
                  {busy ? '测试连接中…' : providerChoice === 'opencode-go' ? '导入并测试连接' : '保存并测试连接'}
                </button>
              </div>
            </div>
          )}

          {step === 3 && (
            <div className="col" style={{ gap: 14 }}>
              <div>
                <span className="badge onboarding-ok">✓ 连接测试通过</span>
              </div>
              <p className="onboarding-hint">
                {providerChoice === 'opencode-go'
                  ? 'OpenCode Go 网关已就绪：DeepSeek/GLM/GPT/Grok/Kimi 等模型全量可用，你可以在设置中随时调整各任务路由的模型。'
                  : '默认资源已就绪：模型路由、6 个流派预设、反 AI 规则库。你可以随时在设置中调整模型参数。'}
              </p>
              <div className="onboarding-actions">
                <button className="primary onboarding-primary" onClick={onDone}>进入工作台</button>
              </div>
            </div>
          )}
        </div>

        {step !== 3 && (
          <div className="onboarding-foot">
            <button className="onboarding-skip" disabled={skipping || busy} onClick={() => void skip()}>
              {skipping ? '正在进入…' : '先跳过，稍后在设置里配'}
            </button>
            <span className="muted t-small">跳过可离线浏览书架、演示书与写作界面；配置入口保留在侧栏设置中。</span>
          </div>
        )}
      </div>
    </div>
  )
}
