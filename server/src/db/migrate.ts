import { DatabaseSync } from 'node:sqlite'
import { copyFileSync, mkdirSync, readdirSync, rmSync, existsSync } from 'node:fs'
import { dirname, join } from 'node:path'

const MIGRATIONS: Array<{ version: number; statements: string[] }> = [
  {
    version: 1,
    statements: [
      `CREATE TABLE IF NOT EXISTS novel (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        title TEXT NOT NULL DEFAULT '',
        inspiration TEXT NOT NULL DEFAULT '',
        direction_json TEXT NOT NULL DEFAULT '[]',
        title_group_json TEXT NOT NULL DEFAULT '[]',
        framing_json TEXT NOT NULL DEFAULT '{}',
        status TEXT NOT NULL DEFAULT 'draft',
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      )`,
      `CREATE TABLE IF NOT EXISTS world (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        novel_id INTEGER NOT NULL UNIQUE REFERENCES novel(id) ON DELETE CASCADE,
        manual_json TEXT NOT NULL DEFAULT '{}',
        factions_json TEXT NOT NULL DEFAULT '[]',
        map_json TEXT NOT NULL DEFAULT '{}',
        timeline_json TEXT NOT NULL DEFAULT '[]',
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      )`,
      `CREATE TABLE IF NOT EXISTS character (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        novel_id INTEGER NOT NULL REFERENCES novel(id) ON DELETE CASCADE,
        name TEXT NOT NULL DEFAULT '',
        profile_json TEXT NOT NULL DEFAULT '{}',
        status TEXT NOT NULL DEFAULT 'pending',
        ledger_json TEXT NOT NULL DEFAULT '{}',
        image_path TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      )`,
      `CREATE TABLE IF NOT EXISTS volume (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        novel_id INTEGER NOT NULL REFERENCES novel(id) ON DELETE CASCADE,
        title TEXT NOT NULL DEFAULT '',
        strategy_json TEXT NOT NULL DEFAULT '{}',
        skeleton_json TEXT NOT NULL DEFAULT '{}',
        order_index INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      )`,
      `CREATE TABLE IF NOT EXISTS beat (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        volume_id INTEGER NOT NULL REFERENCES volume(id) ON DELETE CASCADE,
        title TEXT NOT NULL DEFAULT '',
        summary TEXT NOT NULL DEFAULT '',
        order_index INTEGER NOT NULL DEFAULT 0
      )`,
      `CREATE TABLE IF NOT EXISTS chapter (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        novel_id INTEGER NOT NULL REFERENCES novel(id) ON DELETE CASCADE,
        volume_id INTEGER REFERENCES volume(id) ON DELETE SET NULL,
        beat_id INTEGER REFERENCES beat(id) ON DELETE SET NULL,
        title TEXT NOT NULL DEFAULT '',
        summary TEXT NOT NULL DEFAULT '',
        goal_json TEXT NOT NULL DEFAULT '{}',
        content TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'planned',
        review_json TEXT NOT NULL DEFAULT '{}',
        fix_history_json TEXT NOT NULL DEFAULT '[]',
        word_count INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      )`,
      `CREATE TABLE IF NOT EXISTS chapter_version (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        chapter_id INTEGER NOT NULL REFERENCES chapter(id) ON DELETE CASCADE,
        content TEXT NOT NULL DEFAULT '',
        note TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      )`,
      `CREATE TABLE IF NOT EXISTS foreshadow (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        novel_id INTEGER NOT NULL REFERENCES novel(id) ON DELETE CASCADE,
        chapter_id INTEGER REFERENCES chapter(id) ON DELETE SET NULL,
        content TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'laid'
      )`,
      `CREATE TABLE IF NOT EXISTS fact (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        novel_id INTEGER NOT NULL REFERENCES novel(id) ON DELETE CASCADE,
        chapter_id INTEGER REFERENCES chapter(id) ON DELETE SET NULL,
        content TEXT NOT NULL DEFAULT '',
        confirmed INTEGER NOT NULL DEFAULT 0
      )`,
      `CREATE TABLE IF NOT EXISTS timeline_event (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        novel_id INTEGER NOT NULL REFERENCES novel(id) ON DELETE CASCADE,
        chapter_id INTEGER REFERENCES chapter(id) ON DELETE SET NULL,
        title TEXT NOT NULL DEFAULT '',
        content TEXT NOT NULL DEFAULT '',
        time_ref TEXT NOT NULL DEFAULT ''
      )`,
      `CREATE TABLE IF NOT EXISTS style_asset (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        novel_id INTEGER REFERENCES novel(id) ON DELETE CASCADE,
        name TEXT NOT NULL DEFAULT '',
        features_json TEXT NOT NULL DEFAULT '[]',
        rules_json TEXT NOT NULL DEFAULT '{}',
        samples_json TEXT NOT NULL DEFAULT '[]',
        anti_ai_rules_json TEXT NOT NULL DEFAULT '[]',
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      )`,
      `CREATE TABLE IF NOT EXISTS genre_asset (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        novel_id INTEGER REFERENCES novel(id) ON DELETE CASCADE,
        name TEXT NOT NULL DEFAULT '',
        genre_type TEXT NOT NULL DEFAULT '',
        propulsion_json TEXT NOT NULL DEFAULT '[]',
        payoff_json TEXT NOT NULL DEFAULT '[]',
        conflict_json TEXT NOT NULL DEFAULT '[]',
        beat_templates_json TEXT NOT NULL DEFAULT '[]'
      )`,
      `CREATE TABLE IF NOT EXISTS book_analysis (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        novel_id INTEGER NOT NULL REFERENCES novel(id) ON DELETE CASCADE,
        depth TEXT NOT NULL DEFAULT 'standard',
        result_json TEXT NOT NULL DEFAULT '{}',
        status TEXT NOT NULL DEFAULT 'pending',
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      )`,
      `CREATE TABLE IF NOT EXISTS kb_doc (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        novel_id INTEGER NOT NULL REFERENCES novel(id) ON DELETE CASCADE,
        title TEXT NOT NULL DEFAULT '',
        source TEXT NOT NULL DEFAULT '',
        content TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'raw',
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      )`,
      `CREATE TABLE IF NOT EXISTS kb_chunk (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        doc_id INTEGER NOT NULL REFERENCES kb_doc(id) ON DELETE CASCADE,
        content TEXT NOT NULL DEFAULT '',
        hash TEXT NOT NULL UNIQUE,
        embedding_json TEXT NOT NULL DEFAULT '[]'
      )`,
      `CREATE TABLE IF NOT EXISTS prompt_asset (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL DEFAULT '',
        task_type TEXT NOT NULL DEFAULT '',
        template TEXT NOT NULL DEFAULT '',
        slots_json TEXT NOT NULL DEFAULT '{}',
        notes TEXT NOT NULL DEFAULT ''
      )`,
      `CREATE TABLE IF NOT EXISTS provider (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL UNIQUE,
        base_url TEXT NOT NULL DEFAULT '',
        api_key_encrypted TEXT NOT NULL DEFAULT '',
        is_custom INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      )`,
      `CREATE TABLE IF NOT EXISTS model_route (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        task_type TEXT NOT NULL UNIQUE,
        provider_id INTEGER NOT NULL REFERENCES provider(id) ON DELETE CASCADE,
        model TEXT NOT NULL DEFAULT '',
        thinking_enabled INTEGER NOT NULL DEFAULT 0,
        reasoning_effort TEXT NOT NULL DEFAULT 'high',
        temperature REAL,
        max_tokens INTEGER NOT NULL DEFAULT 8192,
        fallback_json TEXT NOT NULL DEFAULT '[]',
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      )`,
      `CREATE TABLE IF NOT EXISTS quality_debt (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        chapter_id INTEGER NOT NULL REFERENCES chapter(id) ON DELETE CASCADE,
        issue TEXT NOT NULL DEFAULT '',
        severity TEXT NOT NULL DEFAULT 'medium',
        resolved INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      )`,
      `CREATE TABLE IF NOT EXISTS job (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        type TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'queued',
        progress REAL NOT NULL DEFAULT 0,
        payload_json TEXT NOT NULL DEFAULT '{}',
        result_json TEXT NOT NULL DEFAULT '{}',
        error TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      )`,
      `CREATE TABLE IF NOT EXISTS agent (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL DEFAULT '',
        role TEXT NOT NULL DEFAULT '',
        system_prompt TEXT NOT NULL DEFAULT '',
        model_route_id INTEGER REFERENCES model_route(id) ON DELETE SET NULL,
        tools_json TEXT NOT NULL DEFAULT '[]',
        enabled INTEGER NOT NULL DEFAULT 1
      )`,
      `CREATE TABLE IF NOT EXISTS agent_session (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        agent_id INTEGER NOT NULL REFERENCES agent(id) ON DELETE CASCADE,
        novel_id INTEGER REFERENCES novel(id) ON DELETE CASCADE,
        messages_json TEXT NOT NULL DEFAULT '[]',
        context_json TEXT NOT NULL DEFAULT '{}',
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      )`,
      `CREATE TABLE IF NOT EXISTS director_followup (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        novel_id INTEGER NOT NULL REFERENCES novel(id) ON DELETE CASCADE,
        stage TEXT NOT NULL DEFAULT '',
        checkpoint_json TEXT NOT NULL DEFAULT '{}',
        status TEXT NOT NULL DEFAULT 'running',
        model_route_id INTEGER REFERENCES model_route(id) ON DELETE SET NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      )`,
      `CREATE TABLE IF NOT EXISTS usage_log (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        novel_id INTEGER REFERENCES novel(id) ON DELETE SET NULL,
        task_type TEXT NOT NULL DEFAULT '',
        provider TEXT NOT NULL DEFAULT '',
        model TEXT NOT NULL DEFAULT '',
        input_tokens INTEGER NOT NULL DEFAULT 0,
        output_tokens INTEGER NOT NULL DEFAULT 0,
        cache_hit INTEGER NOT NULL DEFAULT 0,
        cache_miss INTEGER NOT NULL DEFAULT 0,
        cost_estimate REAL NOT NULL DEFAULT 0,
        degraded INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      )`,
      `CREATE INDEX IF NOT EXISTS idx_character_novel ON character(novel_id)`,
      `CREATE INDEX IF NOT EXISTS idx_volume_novel ON volume(novel_id)`,
      `CREATE INDEX IF NOT EXISTS idx_beat_volume ON beat(volume_id)`,
      `CREATE INDEX IF NOT EXISTS idx_chapter_novel_status ON chapter(novel_id, status)`,
      `CREATE INDEX IF NOT EXISTS idx_chapter_volume ON chapter(volume_id)`,
      `CREATE INDEX IF NOT EXISTS idx_chapter_version_chapter ON chapter_version(chapter_id)`,
      `CREATE INDEX IF NOT EXISTS idx_foreshadow_novel ON foreshadow(novel_id)`,
      `CREATE INDEX IF NOT EXISTS idx_fact_novel ON fact(novel_id)`,
      `CREATE INDEX IF NOT EXISTS idx_kb_doc_novel ON kb_doc(novel_id)`,
      `CREATE INDEX IF NOT EXISTS idx_kb_chunk_doc ON kb_chunk(doc_id)`,
      `CREATE INDEX IF NOT EXISTS idx_usage_created ON usage_log(created_at)`,
      `CREATE INDEX IF NOT EXISTS idx_usage_novel ON usage_log(novel_id)`
    ]
  },
  {
    version: 2,
    statements: [
      `ALTER TABLE novel ADD COLUMN genre TEXT NOT NULL DEFAULT ''`
    ]
  },
  {
    version: 3,
    statements: [
      // agent_session.agent_id 改可空（Creative Hub 会话可不绑定 agent）
      `ALTER TABLE agent_session RENAME TO agent_session_old`,
      `CREATE TABLE agent_session (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        agent_id INTEGER REFERENCES agent(id) ON DELETE CASCADE,
        novel_id INTEGER REFERENCES novel(id) ON DELETE CASCADE,
        messages_json TEXT NOT NULL DEFAULT '[]',
        context_json TEXT NOT NULL DEFAULT '{}',
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      )`,
      `INSERT INTO agent_session (id, agent_id, novel_id, messages_json, context_json, updated_at)
       SELECT id, agent_id, novel_id, messages_json, context_json, updated_at FROM agent_session_old`,
      `DROP TABLE agent_session_old`
    ]
  },
  {
    // P17-2：推进模式库（升级流/日常流等节奏模板）+ 世界样本库
    version: 4,
    statements: [
      `CREATE TABLE IF NOT EXISTS story_mode (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL UNIQUE,
        description TEXT NOT NULL DEFAULT '',
        pattern_json TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      )`,
      `CREATE TABLE IF NOT EXISTS world_template (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        manual_json TEXT NOT NULL DEFAULT '{}',
        factions_json TEXT NOT NULL DEFAULT '[]',
        map_json TEXT NOT NULL DEFAULT '{}',
        timeline_json TEXT NOT NULL DEFAULT '[]',
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      )`
    ]
  },
  {
    // P18 D1：基础角色模板库（跨书角色模板）
    version: 5,
    statements: [
      `CREATE TABLE IF NOT EXISTS base_character (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        profile_json TEXT NOT NULL DEFAULT '{}',
        ledger_json TEXT NOT NULL DEFAULT '{}',
        source_novel_id INTEGER REFERENCES novel(id) ON DELETE SET NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      )`
    ]
  },
  {
    // P19 ①：书级创作引导（两级引导：书级持久化 + 单次随请求）
    version: 6,
    statements: [
      `ALTER TABLE novel ADD COLUMN guidance TEXT NOT NULL DEFAULT ''`
    ]
  },
  {
    // P19 ②⑤：写作偏好设置（语言 / 格式 / 写作模式），应用级
    version: 7,
    statements: [
      `CREATE TABLE IF NOT EXISTS app_settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL DEFAULT ''
      )`,
      `INSERT OR IGNORE INTO app_settings (key, value) VALUES
        ('lang', 'simplified'),
        ('format', 'paragraph'),
        ('writingMode', 'standard')`
    ]
  },
  {
    // P20：看门狗字段 + 质量债可消费 + 高频 WHERE 列索引
    version: 8,
    statements: [
      `ALTER TABLE job ADD COLUMN started_at TEXT`,
      `ALTER TABLE quality_debt ADD COLUMN resolved INTEGER NOT NULL DEFAULT 0`,
      `CREATE INDEX IF NOT EXISTS idx_job_status ON job (status)`,
      `CREATE INDEX IF NOT EXISTS idx_style_asset_novel ON style_asset (novel_id)`,
      `CREATE INDEX IF NOT EXISTS idx_genre_asset_novel ON genre_asset (novel_id)`,
      `CREATE INDEX IF NOT EXISTS idx_book_analysis_novel ON book_analysis (novel_id)`,
      `CREATE INDEX IF NOT EXISTS idx_agent_session_novel ON agent_session (novel_id)`,
      `CREATE INDEX IF NOT EXISTS idx_director_followup_novel ON director_followup (novel_id)`,
      `CREATE INDEX IF NOT EXISTS idx_quality_debt_chapter ON quality_debt (chapter_id)`,
      `CREATE INDEX IF NOT EXISTS idx_quality_debt_resolved ON quality_debt (resolved)`,
      `CREATE INDEX IF NOT EXISTS idx_timeline_event_novel ON timeline_event (novel_id)`,
      `CREATE INDEX IF NOT EXISTS idx_usage_log_created ON usage_log (created_at)`
    ]
  },
  {
    // P21-1：智能体资产化 + 技能体系 + 创作方案（创造工坊地基）
    version: 9,
    statements: [
      `ALTER TABLE agent ADD COLUMN description TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE agent ADD COLUMN skills_json TEXT NOT NULL DEFAULT '[]'`,
      `ALTER TABLE agent ADD COLUMN body_md TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE agent ADD COLUMN is_custom INTEGER NOT NULL DEFAULT 0`,
      `CREATE TABLE IF NOT EXISTS skill (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL DEFAULT '',
        description TEXT NOT NULL DEFAULT '',
        body_md TEXT NOT NULL DEFAULT '',
        novel_id INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      )`,
      `CREATE INDEX IF NOT EXISTS idx_skill_novel ON skill (novel_id)`,
      `CREATE TABLE IF NOT EXISTS agent_skill (
        agent_id INTEGER NOT NULL REFERENCES agent(id) ON DELETE CASCADE,
        skill_id INTEGER NOT NULL REFERENCES skill(id) ON DELETE CASCADE,
        PRIMARY KEY (agent_id, skill_id)
      )`,
      `CREATE TABLE IF NOT EXISTS solution (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL DEFAULT '',
        description TEXT NOT NULL DEFAULT '',
        primary_agent_id INTEGER REFERENCES agent(id) ON DELETE SET NULL,
        steps_json TEXT NOT NULL DEFAULT '[]',
        version INTEGER NOT NULL DEFAULT 1,
        enabled INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      )`,
      `CREATE INDEX IF NOT EXISTS idx_solution_enabled ON solution (enabled)`,
      `CREATE TABLE IF NOT EXISTS solution_version (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        solution_id INTEGER NOT NULL REFERENCES solution(id) ON DELETE CASCADE,
        steps_json TEXT NOT NULL DEFAULT '[]',
        note TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      )`
    ]
  },
  {
    // P23 批2：外部书容器（拆书导入——不参与导演/生产链）
    version: 10,
    statements: [
      `ALTER TABLE novel ADD COLUMN is_external INTEGER NOT NULL DEFAULT 0`,
      `ALTER TABLE novel ADD COLUMN source_file TEXT NOT NULL DEFAULT ''`
    ]
  },
  {
    // P23 批3（N8）：提示词出厂模板（还原用）
    version: 11,
    statements: [
      `ALTER TABLE prompt_asset ADD COLUMN original_template TEXT NOT NULL DEFAULT ''`
    ]
  },
  {
    // P27 1-3：最近使用（小说列表排序）
    version: 12,
    statements: [
      `ALTER TABLE novel ADD COLUMN last_opened_at TEXT`
    ]
  },
  {
    // P30：书级生产方案绑定（production pipeline 逐章走流水线）
    // v0.9.0（审查 #13）：列定义加 REFERENCES（新库生效）；已有库由路由层绑定校验兜底（404/409）
    version: 13,
    statements: [
      `ALTER TABLE novel ADD COLUMN current_solution_id INTEGER REFERENCES solution(id) ON DELETE SET NULL`
    ]
  },
  {
    // v0.10.0（批B）：成本预警月度阈值 / 质量债自动修复开关（默认值；复用 v7 的 app_settings 表）
    version: 14,
    statements: [
      `INSERT OR IGNORE INTO app_settings (key, value) VALUES
        ('cost_monthly_budget', '0'),
        ('auto_fix_debts', '1')`
    ]
  },
  {
    // 写书修复（2026-08-12）：全局知识库占位书（novel_id=0）——/knowledge 端点写死 0，
    // 但 novel 表无 id=0 行导致 FK 409（知识库新建功能实际不可用）；全局文档对所有书可见
    version: 15,
    statements: [
      `INSERT OR IGNORE INTO novel (id, title, inspiration, status) VALUES (0, '__global__', '', 'draft')`
    ]
  },
  {
    // v0.15.0：用户创作约束机制——主角名/叙事红线等硬约束独立存储（不受导演 framing 覆盖影响）
    version: 16,
    statements: [
      `ALTER TABLE novel ADD COLUMN constraints_json TEXT NOT NULL DEFAULT '[]'`
    ]
  },
  {
    // v0.16.0：汇率设置（USD→CNY：默认 7.2；source=auto 时启动自动联网更新，manual 时手动覆盖优先）
    // v0.21.0（审查 P3 LOW：迁移数组物理排序）——此前 17 块位于 14/15 之间，与 version 升序不符
    version: 17,
    statements: [
      `INSERT OR IGNORE INTO app_settings (key, value) VALUES
        ('cny_usd_rate', '7.2'),
        ('cny_usd_rate_source', 'auto'),
        ('cny_usd_rate_at', '')`
    ]
  },
  {
    // v0.17.0（审查 M10）：reserved 落库——预留路由（未消费）此前仅 seed 数组标记，DB 无法区分死配置
    version: 18,
    statements: [
      `ALTER TABLE model_route ADD COLUMN reserved INTEGER NOT NULL DEFAULT 0`,
      `UPDATE model_route SET reserved = 1 WHERE task_type IN ('planning', 'review', 'analysis', 'summary', 'director', 'embedding')`
    ]
  },
  {
    // v0.18.0：联网查找开关（默认关闭；启用后知识库联网搜索 + 世界观生成可选注入，零 key Wikipedia）
    version: 19,
    statements: [
      `INSERT OR IGNORE INTO app_settings (key, value) VALUES ('web_search_enabled', '0')`
    ]
  },
  {
    // v0.19.0：人类/AI 字数分离统计（编辑器按来源累计，保存时 delta 上报）
    version: 20,
    statements: [
      `ALTER TABLE chapter ADD COLUMN ai_words INTEGER NOT NULL DEFAULT 0`,
      `ALTER TABLE chapter ADD COLUMN human_words INTEGER NOT NULL DEFAULT 0`
    ]
  },
  {
    // 重构计划 R2：job.claim_token——scheduler 原子抢占身份。
    // 迟到协程（旧 token）的进度/收尾写入因 id+claim_token+status='running' 不匹配被拒绝（changes=0）；
    // 每次 claim 重新生成，重排队（retry/重启恢复）置 NULL。向前兼容：旧数据默认 NULL。
    version: 21,
    statements: [`ALTER TABLE job ADD COLUMN claim_token TEXT`]
  },
  {
    // 重构计划 R4.1：chapter.generation_token——章节级生成身份（与 job claim token 不同源不同生命周期）。
    // 新一轮抢占覆盖 token 后，旧生成协程的落库/失败处理因 id+novel_id+generation_token+status='generating'
    // 不匹配被拒；重启恢复（generating→planned）一并清空。
    version: 22,
    statements: [`ALTER TABLE chapter ADD COLUMN generation_token TEXT`]
  },
  {
    // B1 词条触发注入（D124）：kb_doc.keywords——逗号分隔触发词，内容命中即注入该词条设定。
    // 与相似度检索并存：相似度按相关性召回（超窗兜底），触发式切中关键词即注入（NovelAI Lorebook 机制）。
    version: 23,
    statements: [`ALTER TABLE kb_doc ADD COLUMN keywords TEXT NOT NULL DEFAULT ''`]
  },
  {
    // D146：正文保存/恢复回执与正文同事务提交，重放不重复累计字数。
    version: 24,
    statements: [`CREATE TABLE IF NOT EXISTS chapter_save_receipt (
      chapter_id INTEGER NOT NULL REFERENCES chapter(id) ON DELETE CASCADE,
      operation_id TEXT NOT NULL,
      request_hash TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      PRIMARY KEY (chapter_id, operation_id)
    )`]
  },
  {
    // v1.1.3 候选（P6 素材库）：词料库与热点库（全局素材，不隶属某一本书）
    // 移植自 DSH 写作台 dsh-novel-suite v0.9.0（MIT）story/lexicon 与 story/hotspot 的存储形状。
    version: 25,
    statements: [
      `CREATE TABLE IF NOT EXISTS lexicon_entry (
        id TEXT PRIMARY KEY,
        text TEXT NOT NULL DEFAULT '',
        kind TEXT NOT NULL DEFAULT 'word',
        tags_json TEXT NOT NULL DEFAULT '[]',
        note TEXT NOT NULL DEFAULT '',
        source TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      )`,
      `CREATE TABLE IF NOT EXISTS hotspot_card (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL DEFAULT '',
        source TEXT NOT NULL DEFAULT '',
        date TEXT NOT NULL DEFAULT '',
        category TEXT NOT NULL DEFAULT 'other',
        url TEXT NOT NULL DEFAULT '',
        tags_json TEXT NOT NULL DEFAULT '[]',
        note TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      )`,
      `CREATE INDEX IF NOT EXISTS idx_lexicon_kind ON lexicon_entry(kind)`,
      `CREATE INDEX IF NOT EXISTS idx_hotspot_date ON hotspot_card(date)`
    ]
  },
  {
    // v1.1.3 候选（P4 账本扩展）：在 fact/foreshadow 基础上增量加关系/弧线/契约/认知/阶梯
    // 通用账本行（kind 枚举：relation/arc/pledge/cognition/ladder），只写被分析实际写入的类别。
    version: 26,
    statements: [
      `CREATE TABLE IF NOT EXISTS ledger_entry (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        novel_id INTEGER NOT NULL REFERENCES novel(id) ON DELETE CASCADE,
        kind TEXT NOT NULL,
        subject TEXT NOT NULL DEFAULT '',
        object TEXT NOT NULL DEFAULT '',
        key TEXT NOT NULL DEFAULT '',
        value TEXT NOT NULL DEFAULT '',
        chapter INTEGER,
        note TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT '',
        source TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now')),
        UNIQUE (novel_id, kind, key)
      )`,
      `CREATE INDEX IF NOT EXISTS idx_ledger_entry_novel_kind ON ledger_entry(novel_id, kind)`
    ]
  },
  {
    // v1.1.3 候选（P0-3 门禁不可绕过）：章节级写前门禁契约（服务端存储，请求体不可跳过）
    // gate_json 为 '{}' 表示本章无契约；有契约则 PATCH 保存正文必跑 checkGates。
    version: 27,
    statements: [`ALTER TABLE chapter ADD COLUMN gate_json TEXT NOT NULL DEFAULT '{}'`]
  },
  {
    // v1.1.3 候选（P1-1 伏笔修复）：实际回收章（可空）——已回收但无具体回收章时不再伪填埋设章
    version: 28,
    statements: [`ALTER TABLE foreshadow ADD COLUMN payoff_chapter INTEGER`]
  },
  {
    // v1.1.3 候选（技能路由）：技能触发标签（逗号分隔，按任务单/角色/章节特征命中；空=不参与条件触发）
    version: 29,
    statements: [`ALTER TABLE skill ADD COLUMN tags TEXT NOT NULL DEFAULT ''`]
  },
  {
    // v1.1.3 候选（信息可见性知识层）：规则账本（谁可以知道）+ 认知行（实际谁知道）
    version: 30,
    statements: [
      `CREATE TABLE IF NOT EXISTS knowledge_ledger (
        novel_id INTEGER PRIMARY KEY REFERENCES novel(id) ON DELETE CASCADE,
        ledger_json TEXT NOT NULL DEFAULT '{}',
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      )`,
      `CREATE TABLE IF NOT EXISTS cognition (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        novel_id INTEGER NOT NULL REFERENCES novel(id) ON DELETE CASCADE,
        subject TEXT NOT NULL DEFAULT '',
        info TEXT NOT NULL DEFAULT '',
        verb TEXT NOT NULL DEFAULT 'knows',
        chapter INTEGER NOT NULL DEFAULT 0,
        via TEXT NOT NULL DEFAULT '',
        note TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      )`,
      `CREATE INDEX IF NOT EXISTS idx_cognition_novel ON cognition (novel_id, chapter)`
    ]
  },
  {
    // v1.1.3 候选（P0 熔炼）：审读轮次/发现项与作者裁决 + 作者级/本书级长期记忆
    version: 31,
    statements: [
      `CREATE TABLE IF NOT EXISTS review_round (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        novel_id INTEGER NOT NULL REFERENCES novel(id) ON DELETE CASCADE,
        chapter_id INTEGER REFERENCES chapter(id) ON DELETE SET NULL,
        chapter_no INTEGER,
        fingerprint TEXT NOT NULL DEFAULT '',
        strict INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'open',
        counts_json TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      )`,
      `CREATE INDEX IF NOT EXISTS idx_review_round_novel ON review_round(novel_id, id)`,
      `CREATE TABLE IF NOT EXISTS review_finding (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        round_id INTEGER NOT NULL REFERENCES review_round(id) ON DELETE CASCADE,
        novel_id INTEGER NOT NULL REFERENCES novel(id) ON DELETE CASCADE,
        chapter_id INTEGER REFERENCES chapter(id) ON DELETE SET NULL,
        chapter_no INTEGER,
        module TEXT NOT NULL DEFAULT '',
        code TEXT NOT NULL DEFAULT '',
        severity TEXT NOT NULL DEFAULT 'warn',
        blocking INTEGER NOT NULL DEFAULT 0,
        message TEXT NOT NULL DEFAULT '',
        quote TEXT NOT NULL DEFAULT '',
        fix_hint TEXT NOT NULL DEFAULT '',
        identity TEXT NOT NULL DEFAULT '',
        fingerprint TEXT NOT NULL DEFAULT '',
        disposition TEXT NOT NULL DEFAULT 'pending',
        reason TEXT NOT NULL DEFAULT '',
        inherited INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      )`,
      `CREATE INDEX IF NOT EXISTS idx_review_finding_round ON review_finding(round_id, id)`,
      `CREATE INDEX IF NOT EXISTS idx_review_finding_novel ON review_finding(novel_id, chapter_id)`,
      `CREATE TABLE IF NOT EXISTS memory_entry (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        owner TEXT NOT NULL DEFAULT 'book',
        novel_id INTEGER NOT NULL DEFAULT 0,
        kind TEXT NOT NULL DEFAULT 'decision',
        text TEXT NOT NULL DEFAULT '',
        text_hash TEXT NOT NULL DEFAULT '',
        source TEXT NOT NULL DEFAULT '',
        chapter_id INTEGER REFERENCES chapter(id) ON DELETE SET NULL,
        status TEXT NOT NULL DEFAULT 'active',
        note TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now')),
        UNIQUE (owner, novel_id, kind, text_hash)
      )`,
      `CREATE INDEX IF NOT EXISTS idx_memory_owner_novel ON memory_entry(owner, novel_id, kind)`
    ]
  },
  {
    // v1.1.3 候选（P2 草稿分支/留档）：版本角色（snapshot 普通快照 / candidate 草稿候选 / selected 选定稿）+ 置顶保护
    version: 32,
    statements: [
      `ALTER TABLE chapter_version ADD COLUMN role TEXT NOT NULL DEFAULT 'snapshot'`,
      `ALTER TABLE chapter_version ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0`,
      `CREATE INDEX IF NOT EXISTS idx_chapter_version_role ON chapter_version(chapter_id, role, pinned)`
    ]
  },
  {
    // B3：知识库检索缓存版本探针。避免每章为计算内容 hash 读取全部 kb_doc 正文。
    // updated_at 由触发器维护为单调值，覆盖正文/标题/状态等会影响检索结果的变更。
    version: 33,
    statements: [
      `ALTER TABLE kb_doc ADD COLUMN updated_at INTEGER NOT NULL DEFAULT 0`,
      `UPDATE kb_doc
       SET updated_at = CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER)
       WHERE updated_at = 0`,
      `CREATE TRIGGER IF NOT EXISTS kb_doc_touch_updated_at
       AFTER UPDATE OF novel_id, title, source, content, status ON kb_doc
       BEGIN
         UPDATE kb_doc
         SET updated_at = MAX(
           CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER),
           (SELECT COALESCE(MAX(updated_at), 0) + 1 FROM kb_doc)
         )
         WHERE id = NEW.id;
       END`
    ]
  },
  {
    // 四战役整改·战役一（D167）：书核与设计面重做（只加不删，旧 JSON 保留只读回退）
    // contract_part 作品契约六部 + 三态；world_entry/world_fact 世界书条目与事实；
    // character 扩展列 + character_relation 关系边；volume_plan 卷纲四段；chapter_outline 章细纲；
    // chapter.stage/stage_history_json 生命周期（战役二启用）；novel.completed_at/length_policy_json。
    version: 34,
    statements: [
      `CREATE TABLE IF NOT EXISTS contract_part (
        novel_id INTEGER NOT NULL REFERENCES novel(id) ON DELETE CASCADE,
        key TEXT NOT NULL,
        state TEXT NOT NULL DEFAULT 'blank',
        body TEXT NOT NULL DEFAULT '',
        version INTEGER NOT NULL DEFAULT 1,
        updated_at TEXT NOT NULL DEFAULT (datetime('now')),
        PRIMARY KEY (novel_id, key)
      )`,
      `CREATE TABLE IF NOT EXISTS world_entry (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        novel_id INTEGER NOT NULL REFERENCES novel(id) ON DELETE CASCADE,
        name TEXT NOT NULL DEFAULT '',
        type TEXT NOT NULL DEFAULT 'setting',
        aliases_json TEXT NOT NULL DEFAULT '[]',
        description TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'active',
        first_chapter INTEGER,
        tags_json TEXT NOT NULL DEFAULT '[]',
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      )`,
      `CREATE INDEX IF NOT EXISTS idx_world_entry_novel ON world_entry(novel_id)`,
      `CREATE TABLE IF NOT EXISTS world_fact (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        novel_id INTEGER NOT NULL REFERENCES novel(id) ON DELETE CASCADE,
        entry_id INTEGER REFERENCES world_entry(id) ON DELETE CASCADE,
        chapter_id INTEGER REFERENCES chapter(id) ON DELETE SET NULL,
        fact TEXT NOT NULL DEFAULT '',
        evidence_quote TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      )`,
      `CREATE INDEX IF NOT EXISTS idx_world_fact_novel ON world_fact(novel_id, entry_id)`,
      `ALTER TABLE character ADD COLUMN aliases_json TEXT NOT NULL DEFAULT '[]'`,
      `ALTER TABLE character ADD COLUMN role_type TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE character ADD COLUMN appearance TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE character ADD COLUMN personality TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE character ADD COLUMN goal TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE character ADD COLUMN weakness TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE character ADD COLUMN background TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE character ADD COLUMN arc_json TEXT NOT NULL DEFAULT '[]'`,
      `ALTER TABLE character ADD COLUMN voice TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE character ADD COLUMN first_chapter INTEGER`,
      `ALTER TABLE character ADD COLUMN importance TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE character ADD COLUMN tags_json TEXT NOT NULL DEFAULT '[]'`,
      `CREATE TABLE IF NOT EXISTS character_relation (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        novel_id INTEGER NOT NULL REFERENCES novel(id) ON DELETE CASCADE,
        from_id INTEGER NOT NULL REFERENCES character(id) ON DELETE CASCADE,
        to_id INTEGER NOT NULL REFERENCES character(id) ON DELETE CASCADE,
        relation TEXT NOT NULL DEFAULT '',
        note TEXT NOT NULL DEFAULT '',
        since_chapter INTEGER
      )`,
      `CREATE INDEX IF NOT EXISTS idx_character_relation_novel ON character_relation(novel_id)`,
      `CREATE TABLE IF NOT EXISTS volume_plan (
        volume_id INTEGER PRIMARY KEY REFERENCES volume(id) ON DELETE CASCADE,
        sections_json TEXT NOT NULL DEFAULT '{}',
        timeline_json TEXT NOT NULL DEFAULT '[]',
        state TEXT NOT NULL DEFAULT 'draft',
        version INTEGER NOT NULL DEFAULT 1,
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      )`,
      `CREATE TABLE IF NOT EXISTS chapter_outline (
        chapter_id INTEGER PRIMARY KEY REFERENCES chapter(id) ON DELETE CASCADE,
        locator_json TEXT NOT NULL DEFAULT '{}',
        units_json TEXT NOT NULL DEFAULT '[]',
        state TEXT NOT NULL DEFAULT 'draft',
        version INTEGER NOT NULL DEFAULT 1,
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      )`,
      `ALTER TABLE chapter ADD COLUMN stage TEXT NOT NULL DEFAULT 'planned'`,
      `ALTER TABLE chapter ADD COLUMN stage_history_json TEXT NOT NULL DEFAULT '[]'`,
      `ALTER TABLE novel ADD COLUMN completed_at TEXT`,
      `ALTER TABLE novel ADD COLUMN length_policy_json TEXT NOT NULL DEFAULT '{}'`
    ]
  },
  {
    // 四战役整改·战役二（D168）：章节流水线 + 自动沉淀/提取（settle_run/settle_candidate）
    // + 风格样本（战役三用）+ 章节补充材料 + 自动沉淀开关 + 章节阶段回填。
    version: 35,
    statements: [
      `CREATE TABLE IF NOT EXISTS settle_run (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        novel_id INTEGER NOT NULL REFERENCES novel(id) ON DELETE CASCADE,
        scope_json TEXT NOT NULL DEFAULT '{}',
        status TEXT NOT NULL DEFAULT 'queued',
        progress_json TEXT NOT NULL DEFAULT '{}',
        total INTEGER NOT NULL DEFAULT 0,
        done INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      )`,
      `CREATE INDEX IF NOT EXISTS idx_settle_run_novel ON settle_run(novel_id, id)`,
      `CREATE TABLE IF NOT EXISTS settle_candidate (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        run_id INTEGER REFERENCES settle_run(id) ON DELETE SET NULL,
        novel_id INTEGER NOT NULL REFERENCES novel(id) ON DELETE CASCADE,
        chapter_id INTEGER REFERENCES chapter(id) ON DELETE SET NULL,
        kind TEXT NOT NULL,
        op TEXT NOT NULL DEFAULT 'add',
        payload_json TEXT NOT NULL DEFAULT '{}',
        evidence_quote TEXT NOT NULL DEFAULT '',
        evidence_chapter_id INTEGER,
        evidence_offset INTEGER NOT NULL DEFAULT -1,
        confidence REAL NOT NULL DEFAULT 0.5,
        status TEXT NOT NULL DEFAULT 'pending',
        decided_at TEXT,
        decision_note TEXT NOT NULL DEFAULT '',
        target_type TEXT NOT NULL DEFAULT '',
        target_id INTEGER,
        result_json TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      )`,
      `CREATE INDEX IF NOT EXISTS idx_settle_candidate_novel ON settle_candidate(novel_id, status, chapter_id)`,
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_settle_candidate_dedupe ON settle_candidate(novel_id, chapter_id, kind, evidence_quote)`,
      `CREATE TABLE IF NOT EXISTS style_sample (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        novel_id INTEGER NOT NULL REFERENCES novel(id) ON DELETE CASCADE,
        chapter_id INTEGER REFERENCES chapter(id) ON DELETE SET NULL,
        scene_type TEXT NOT NULL DEFAULT 'narrative',
        text TEXT NOT NULL DEFAULT '',
        score REAL NOT NULL DEFAULT 0,
        tags_json TEXT NOT NULL DEFAULT '[]',
        source TEXT NOT NULL DEFAULT 'manual',
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      )`,
      `CREATE INDEX IF NOT EXISTS idx_style_sample_novel ON style_sample(novel_id, scene_type)`,
      `CREATE TABLE IF NOT EXISTS chapter_material (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        novel_id INTEGER NOT NULL REFERENCES novel(id) ON DELETE CASCADE,
        chapter_id INTEGER NOT NULL REFERENCES chapter(id) ON DELETE CASCADE,
        section_key TEXT NOT NULL DEFAULT 'other',
        content TEXT NOT NULL DEFAULT '',
        source TEXT NOT NULL DEFAULT 'manual',
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      )`,
      `CREATE INDEX IF NOT EXISTS idx_chapter_material_chapter ON chapter_material(chapter_id)`,
      `ALTER TABLE novel ADD COLUMN auto_settle INTEGER NOT NULL DEFAULT 1`,
      `UPDATE chapter SET stage = CASE
         WHEN status IN ('done') THEN 'settled'
         WHEN status IN ('reviewed') THEN 'reviewed'
         WHEN status IN ('written','imported') THEN 'drafted'
         ELSE 'planned' END
       WHERE stage IS NULL OR stage = '' OR (stage = 'planned' AND status IN ('written','imported','reviewed','done'))`
    ]
  },
  {
    // 四战役整改·战役三（D169）：改稿提案（Finding 生成修句提案 → 预览 diff → 采纳写正文）
    version: 36,
    statements: [
      `CREATE TABLE IF NOT EXISTS review_proposal (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        novel_id INTEGER NOT NULL REFERENCES novel(id) ON DELETE CASCADE,
        chapter_id INTEGER NOT NULL REFERENCES chapter(id) ON DELETE CASCADE,
        finding_id INTEGER REFERENCES review_finding(id) ON DELETE SET NULL,
        quote TEXT NOT NULL DEFAULT '',
        before_text TEXT NOT NULL DEFAULT '',
        after_text TEXT NOT NULL DEFAULT '',
        hint TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'open',
        note TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        decided_at TEXT
      )`,
      `CREATE INDEX IF NOT EXISTS idx_review_proposal_chapter ON review_proposal(novel_id, chapter_id, status)`
    ]
  },
  {
    // 四战役整改·战役四（D170）：提示词扩展列与版本、写作知识卡、灵感池、参考书证据化拆书、题材 profile
    version: 37,
    statements: [
      `ALTER TABLE prompt_asset ADD COLUMN scope TEXT NOT NULL DEFAULT 'global'`,
      `ALTER TABLE prompt_asset ADD COLUMN category TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE prompt_asset ADD COLUMN variables_json TEXT NOT NULL DEFAULT '[]'`,
      `ALTER TABLE prompt_asset ADD COLUMN version INTEGER NOT NULL DEFAULT 1`,
      `ALTER TABLE prompt_asset ADD COLUMN enabled INTEGER NOT NULL DEFAULT 1`,
      `CREATE TABLE IF NOT EXISTS prompt_asset_version (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        prompt_id INTEGER NOT NULL REFERENCES prompt_asset(id) ON DELETE CASCADE,
        version INTEGER NOT NULL DEFAULT 1,
        template TEXT NOT NULL DEFAULT '',
        note TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      )`,
      `CREATE TABLE IF NOT EXISTS craft_card (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        code TEXT NOT NULL UNIQUE,
        category TEXT NOT NULL DEFAULT '',
        title TEXT NOT NULL DEFAULT '',
        keywords TEXT NOT NULL DEFAULT '',
        intend_phrases TEXT NOT NULL DEFAULT '',
        genres_json TEXT NOT NULL DEFAULT '[]',
        instruction TEXT NOT NULL DEFAULT '',
        summary TEXT NOT NULL DEFAULT '',
        detail TEXT NOT NULL DEFAULT '',
        good_example TEXT NOT NULL DEFAULT '',
        bad_example TEXT NOT NULL DEFAULT '',
        pitfalls TEXT NOT NULL DEFAULT '',
        extra_json TEXT NOT NULL DEFAULT '{}',
        source TEXT NOT NULL DEFAULT 'builtin',
        status TEXT NOT NULL DEFAULT 'active',
        weight REAL NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      )`,
      `CREATE INDEX IF NOT EXISTS idx_craft_card_category ON craft_card(category, status)`,
      `CREATE TABLE IF NOT EXISTS inspiration (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        scope TEXT NOT NULL DEFAULT 'global',
        title TEXT NOT NULL DEFAULT '',
        body TEXT NOT NULL DEFAULT '',
        tags_json TEXT NOT NULL DEFAULT '[]',
        status TEXT NOT NULL DEFAULT 'inbox',
        source TEXT NOT NULL DEFAULT 'manual',
        reference_json TEXT NOT NULL DEFAULT '{}',
        novel_id INTEGER,
        operation_key TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      )`,
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_inspiration_opkey ON inspiration(operation_key) WHERE operation_key != ''`,
      `CREATE TABLE IF NOT EXISTS reference_book (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        title TEXT NOT NULL DEFAULT '',
        filename TEXT NOT NULL DEFAULT '',
        encoding TEXT NOT NULL DEFAULT 'utf-8',
        total_chars INTEGER NOT NULL DEFAULT 0,
        chapters_json TEXT NOT NULL DEFAULT '[]',
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      )`,
      `CREATE TABLE IF NOT EXISTS reference_mechanism (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        book_id INTEGER NOT NULL REFERENCES reference_book(id) ON DELETE CASCADE,
        batch_index INTEGER NOT NULL DEFAULT 0,
        title TEXT NOT NULL DEFAULT '',
        tags_json TEXT NOT NULL DEFAULT '[]',
        observation TEXT NOT NULL DEFAULT '',
        explanation TEXT NOT NULL DEFAULT '',
        expectation TEXT NOT NULL DEFAULT '',
        choices_consequences TEXT NOT NULL DEFAULT '',
        conditions TEXT NOT NULL DEFAULT '',
        failures TEXT NOT NULL DEFAULT '',
        questions TEXT NOT NULL DEFAULT '',
        no_copy INTEGER NOT NULL DEFAULT 1,
        unknowns TEXT NOT NULL DEFAULT '',
        evidence_quote TEXT NOT NULL DEFAULT '',
        evidence_offset INTEGER NOT NULL DEFAULT -1,
        chapter_index INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'active',
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      )`,
      `CREATE TABLE IF NOT EXISTS genre_profile (
        genre_key TEXT PRIMARY KEY,
        label TEXT NOT NULL DEFAULT '',
        canonical TEXT NOT NULL DEFAULT '',
        aliases_json TEXT NOT NULL DEFAULT '[]',
        subtypes_json TEXT NOT NULL DEFAULT '[]',
        hook_config_json TEXT NOT NULL DEFAULT '{}',
        coolpoint_config_json TEXT NOT NULL DEFAULT '{}',
        micropayoff_config_json TEXT NOT NULL DEFAULT '{}',
        pacing_config_json TEXT NOT NULL DEFAULT '{}',
        override_config_json TEXT NOT NULL DEFAULT '{}',
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      )`
    ]
  },
  {
    // 参考能力核验补齐（D172）：覆盖账本 + 审读发现项来源/不确定性/建议返回/材料版本/完整性
    version: 38,
    statements: [
      `CREATE TABLE IF NOT EXISTS override_ledger (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        novel_id INTEGER NOT NULL REFERENCES novel(id) ON DELETE CASCADE,
        chapter_id INTEGER REFERENCES chapter(id) ON DELETE SET NULL,
        finding_id INTEGER REFERENCES review_finding(id) ON DELETE SET NULL,
        field TEXT NOT NULL DEFAULT '',
        base_value TEXT NOT NULL DEFAULT '',
        override_value TEXT NOT NULL DEFAULT '',
        source_level TEXT NOT NULL DEFAULT 'author',
        reason TEXT NOT NULL DEFAULT '',
        created_by TEXT NOT NULL DEFAULT 'author',
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      )`,
      `CREATE INDEX IF NOT EXISTS idx_override_ledger_novel ON override_ledger(novel_id, chapter_id)`,
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_override_ledger_finding ON override_ledger(finding_id) WHERE finding_id IS NOT NULL`,
      `ALTER TABLE review_finding ADD COLUMN source TEXT NOT NULL DEFAULT 'deterministic'`,
      `ALTER TABLE review_finding ADD COLUMN uncertainty TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE review_finding ADD COLUMN suggested_return TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE review_finding ADD COLUMN material_version TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE review_finding ADD COLUMN completeness TEXT NOT NULL DEFAULT 'full'`
    ]
  },
  {
    // 战役五（D174）：发布资料字段（书名/备选书名/卖点/简介/标签/主角名/平台/一句话推介）
    version: 39,
    statements: [
      `CREATE TABLE IF NOT EXISTS publish_field (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        novel_id INTEGER NOT NULL REFERENCES novel(id) ON DELETE CASCADE,
        key TEXT NOT NULL,
        value TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'blank',
        source TEXT NOT NULL DEFAULT '',
        updated_at TEXT NOT NULL DEFAULT (datetime('now')),
        UNIQUE(novel_id, key)
      )`,
      `CREATE INDEX IF NOT EXISTS idx_publish_field_novel ON publish_field(novel_id)`
    ]
  },
  {
    // 战役六（D175）：审稿闭环——Finding 稳定标识/状态/来源；人工确认快照；章节目标冻结快照
    version: 40,
    statements: [
      `ALTER TABLE review_finding ADD COLUMN finding_id TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE review_finding ADD COLUMN stable_fact_key TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE review_finding ADD COLUMN section_ref TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE review_finding ADD COLUMN status TEXT NOT NULL DEFAULT 'open'`,
      `ALTER TABLE review_finding ADD COLUMN origin TEXT NOT NULL DEFAULT 'ai'`,
      `ALTER TABLE review_finding ADD COLUMN author_reopened INTEGER NOT NULL DEFAULT 0`,
      `ALTER TABLE review_finding ADD COLUMN follow_up TEXT NOT NULL DEFAULT ''`,
      `CREATE INDEX IF NOT EXISTS idx_review_finding_finding ON review_finding(novel_id, chapter_id, finding_id)`,
      `CREATE TABLE IF NOT EXISTS review_confirmation (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        novel_id INTEGER NOT NULL REFERENCES novel(id) ON DELETE CASCADE,
        chapter_id INTEGER NOT NULL REFERENCES chapter(id) ON DELETE CASCADE,
        finding_id TEXT NOT NULL,
        action TEXT NOT NULL DEFAULT 'apply',
        origin TEXT NOT NULL DEFAULT 'author',
        author_reopened INTEGER NOT NULL DEFAULT 0,
        follow_up TEXT NOT NULL DEFAULT '',
        reason TEXT NOT NULL DEFAULT '',
        content_hash TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now')),
        UNIQUE(chapter_id, finding_id)
      )`,
      `CREATE INDEX IF NOT EXISTS idx_review_confirmation_novel ON review_confirmation(novel_id, chapter_id)`,
      `CREATE TABLE IF NOT EXISTS chapter_goal_snapshot (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        novel_id INTEGER NOT NULL REFERENCES novel(id) ON DELETE CASCADE,
        chapter_id INTEGER NOT NULL REFERENCES chapter(id) ON DELETE CASCADE,
        chapter_no INTEGER NOT NULL DEFAULT 1,
        snapshot_json TEXT NOT NULL DEFAULT '{}',
        content_hash TEXT NOT NULL DEFAULT '',
        snapshot_hash TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now')),
        UNIQUE(chapter_id)
      )`,
      `CREATE INDEX IF NOT EXISTS idx_chapter_goal_snapshot_novel ON chapter_goal_snapshot(novel_id, chapter_id)`
    ]
  },
  {
    // 战役七（D176）：爆款能力——开篇规划/张力 policy/brief、角色分级弧光、关系阶段、伏笔 F-01、前30章兑现
    version: 41,
    statements: [
      `ALTER TABLE novel ADD COLUMN opening_plan_json TEXT NOT NULL DEFAULT '{}'`,
      `ALTER TABLE novel ADD COLUMN tension_policy_json TEXT NOT NULL DEFAULT '{}'`,
      `ALTER TABLE novel ADD COLUMN brief_json TEXT NOT NULL DEFAULT '{}'`,
      `ALTER TABLE character ADD COLUMN tier TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE character ADD COLUMN arc_stage TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE character ADD COLUMN arc_stage_note TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE character_relation ADD COLUMN surface TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE character_relation ADD COLUMN truth TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE character_relation ADD COLUMN trigger TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE character_relation ADD COLUMN gain_loss TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE character_relation ADD COLUMN after_change TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE character_relation ADD COLUMN evidence_level TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE character_relation ADD COLUMN knowledge_state TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE foreshadow ADD COLUMN code TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE foreshadow ADD COLUMN planted_chapter INTEGER`,
      `ALTER TABLE foreshadow ADD COLUMN plan_chapter INTEGER`,
      `ALTER TABLE foreshadow ADD COLUMN resolved_chapter INTEGER`,
      `ALTER TABLE foreshadow ADD COLUMN f01_state TEXT NOT NULL DEFAULT 'open'`,
      `ALTER TABLE foreshadow ADD COLUMN tier TEXT NOT NULL DEFAULT ''`,
      `CREATE TABLE IF NOT EXISTS first30_promise (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        novel_id INTEGER NOT NULL REFERENCES novel(id) ON DELETE CASCADE,
        chapter_no INTEGER NOT NULL,
        content TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'planned',
        evidence_quote TEXT NOT NULL DEFAULT '',
        evidence_chapter_id INTEGER REFERENCES chapter(id) ON DELETE SET NULL,
        updated_at TEXT NOT NULL DEFAULT (datetime('now')),
        UNIQUE(novel_id, chapter_no)
      )`,
      `CREATE INDEX IF NOT EXISTS idx_first30_promise_novel ON first30_promise(novel_id, chapter_no)`,
      `CREATE INDEX IF NOT EXISTS idx_foreshadow_f01 ON foreshadow(novel_id, f01_state)`
    ]
  },
  {
    // 战役八（D177）：状态投影/轻检/别名候选队列/记忆层/结构化 state_delta/倒计时
    version: 42,
    statements: [
      `CREATE TABLE IF NOT EXISTS alias_candidate (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        novel_id INTEGER NOT NULL REFERENCES novel(id) ON DELETE CASCADE,
        name TEXT NOT NULL DEFAULT '',
        targets_json TEXT NOT NULL DEFAULT '[]',
        status TEXT NOT NULL DEFAULT 'pending',
        adopted_target TEXT NOT NULL DEFAULT '',
        note TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        decided_at TEXT,
        UNIQUE(novel_id, name)
      )`,
      `CREATE INDEX IF NOT EXISTS idx_alias_candidate_novel ON alias_candidate(novel_id, status)`,
      `CREATE TABLE IF NOT EXISTS state_delta (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        novel_id INTEGER NOT NULL REFERENCES novel(id) ON DELETE CASCADE,
        chapter_id INTEGER REFERENCES chapter(id) ON DELETE SET NULL,
        payload_json TEXT NOT NULL DEFAULT '{}',
        evidence_quote TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      )`,
      `CREATE INDEX IF NOT EXISTS idx_state_delta_novel_chapter ON state_delta(novel_id, chapter_id)`,
      `CREATE TABLE IF NOT EXISTS story_countdown (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        novel_id INTEGER NOT NULL REFERENCES novel(id) ON DELETE CASCADE,
        name TEXT NOT NULL DEFAULT '',
        total_units INTEGER NOT NULL DEFAULT 0,
        elapsed_units INTEGER NOT NULL DEFAULT 0,
        start_chapter INTEGER NOT NULL DEFAULT 1,
        due_chapter INTEGER,
        status TEXT NOT NULL DEFAULT 'active',
        note TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      )`,
      `CREATE INDEX IF NOT EXISTS idx_story_countdown_novel ON story_countdown(novel_id, start_chapter)`,
      `ALTER TABLE memory_entry ADD COLUMN layer TEXT NOT NULL DEFAULT ''`,
      `CREATE INDEX IF NOT EXISTS idx_memory_layer ON memory_entry(owner, novel_id, layer)`
    ]
  },
  {
    version: 43,
    statements: [
      // 未启用的书没有设置行。按日冻结目标，删章保留全书当天的成果。
      `CREATE TABLE IF NOT EXISTS writing_goal (
        novel_id INTEGER PRIMARY KEY REFERENCES novel(id) ON DELETE CASCADE,
        target INTEGER NOT NULL CHECK (target > 0)
      )`,
      `CREATE TABLE IF NOT EXISTS writing_day (
        novel_id INTEGER NOT NULL REFERENCES novel(id) ON DELETE CASCADE,
        day TEXT NOT NULL,
        target INTEGER NOT NULL CHECK (target > 0),
        words INTEGER NOT NULL CHECK (words >= 0),
        PRIMARY KEY (novel_id, day)
      ) WITHOUT ROWID`,
      `CREATE TABLE IF NOT EXISTS writing_chapter_peak (
        chapter_id INTEGER NOT NULL REFERENCES chapter(id) ON DELETE CASCADE,
        day TEXT NOT NULL,
        words INTEGER NOT NULL CHECK (words >= 0),
        PRIMARY KEY (chapter_id, day)
      ) WITHOUT ROWID`,
      `CREATE VIEW IF NOT EXISTS writing_local_day AS SELECT date('now', 'localtime') AS today`,
      // 只由编辑器保存事务短暂设置。回滚会清除标记，其他写入仍以当次 SQL 的本地日期为准。
      `CREATE TABLE IF NOT EXISTS writing_save_day (
        singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
        day TEXT NOT NULL
      )`,
      `CREATE VIEW IF NOT EXISTS writing_peak_day AS
        SELECT coalesce((SELECT day FROM writing_save_day), (SELECT today FROM writing_local_day)) AS today`,
      // 生成、润色、采纳、还原等路径直接改章，统一更新峰值，不凭来源累计变化加分。
      `CREATE TRIGGER IF NOT EXISTS writing_peak_update AFTER UPDATE OF content ON chapter
        WHEN EXISTS (SELECT 1 FROM writing_goal WHERE novel_id = NEW.novel_id)
        BEGIN
          INSERT INTO writing_chapter_peak(chapter_id, day, words)
          VALUES (NEW.id, (SELECT today FROM writing_peak_day), max(OLD.word_count, NEW.word_count))
          ON CONFLICT(chapter_id, day) DO UPDATE SET words = max(words, excluded.words);
        END`,
      `CREATE TRIGGER IF NOT EXISTS writing_peak_insert AFTER INSERT ON chapter
        WHEN NEW.word_count > 0 AND EXISTS (SELECT 1 FROM writing_goal WHERE novel_id = NEW.novel_id)
        BEGIN
          INSERT INTO writing_chapter_peak(chapter_id, day, words)
          VALUES (NEW.id, (SELECT today FROM writing_peak_day), NEW.word_count);
        END`
    ]
  }
]

export const SCHEMA_VERSION = MIGRATIONS[MIGRATIONS.length - 1].version

// v0.25.0（审查 M2）：迁移前快照保留份数
const PRE_MIGRATE_KEEP = 3

/**
 * v0.25.0（审查 M2）：迁移前自动快照。
 * 此前 applyMigrations 直接改库且无任何回滚点；自动备份在启动 5 分钟后才首次执行，
 * 而迁移在启动时同步执行——升级过程中一旦迁移异常（或引入破坏性迁移）无快照可回。
 * 快照失败不阻断迁移（宁可无备份，也不能让应用起不来）。
 */
export function snapshotBeforeMigration(db: DatabaseSync, dbPath: string, from: number, to: number): void {
  try {
    if (!existsSync(dbPath)) return
    const dir = join(dirname(dbPath), 'backups')
    mkdirSync(dir, { recursive: true })
    // WAL 落主库后再复制；内存库 / 非 WAL 模式不支持该 pragma，忽略即可
    try {
      db.exec('PRAGMA wal_checkpoint(TRUNCATE)')
    } catch {
      /* ignore */
    }
    const now = new Date()
    const stamp = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}-${String(now.getHours()).padStart(2, '0')}${String(now.getMinutes()).padStart(2, '0')}${String(now.getSeconds()).padStart(2, '0')}`
    const target = join(dir, `pre-migrate-v${from}-to-v${to}-${stamp}.db`)
    copyFileSync(dbPath, target)
    // 轮转：只保留最近 PRE_MIGRATE_KEEP 份迁移前快照
    const olds = readdirSync(dir)
      .filter((f) => f.startsWith('pre-migrate-') && f.endsWith('.db'))
      .sort()
    while (olds.length > PRE_MIGRATE_KEEP) {
      rmSync(join(dir, olds.shift()!), { force: true })
    }
    console.log(`[migrate] 迁移前快照已保存: ${target}`)
  } catch (err) {
    console.error('[migrate] 迁移前快照失败（不阻断迁移）:', String(err))
  }
}

export function applyMigrations(db: DatabaseSync, dbPath?: string): void {
  db.exec(`CREATE TABLE IF NOT EXISTS _migrations (
    version INTEGER PRIMARY KEY,
    applied_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`)

  const applied = new Set(
    (db.prepare('SELECT version FROM _migrations').all() as Array<{ version: number }>).map(
      (r) => r.version
    )
  )

  // v0.25.0（审查 M2）：升级既有库（current > 0）且有待应用迁移时先快照。
  // 全新库（current === 0）无数据可保，跳过——避免首次安装产生无意义备份。
  const pending = MIGRATIONS.filter((m) => !applied.has(m.version))
  const current = getSchemaVersion(db)
  if (pending.length > 0 && dbPath && current > 0) {
    snapshotBeforeMigration(db, dbPath, current, pending[pending.length - 1].version)
  }

  for (const migration of MIGRATIONS) {
    if (applied.has(migration.version)) continue
    db.exec('BEGIN')
    try {
      for (const stmt of migration.statements) {
        try {
          db.exec(stmt)
        } catch (err) {
          // P20（S4）：ALTER 迁移幂等——旧备份恢复到新应用时列已存在（_migrations 缺失），
          // 跳过 duplicate column name，其余错误照常抛出
          if (stmt.trim().toUpperCase().startsWith('ALTER TABLE') && /duplicate column name/i.test(String(err))) {
            console.log(`[migrate] skip ${stmt.trim().split('\n')[0]} (column already exists)`)
            continue
          }
          throw err
        }
      }
      db.prepare('INSERT INTO _migrations (version) VALUES (?)').run(migration.version)
      db.exec('COMMIT')
      console.log(`[migrate] applied v${migration.version}`)
    } catch (err) {
      db.exec('ROLLBACK')
      throw err
    }
  }
}

export function getSchemaVersion(db: DatabaseSync): number {
  const row = db.prepare('SELECT COALESCE(MAX(version), 0) AS v FROM _migrations').get() as {
    v: number
  }
  return row.v
}
