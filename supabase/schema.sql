-- =============================================================================
-- Google 风格多端互通日程清单 + 课表 · Supabase 数据库一键初始化脚本
-- 遵循 Supabase 安全与 Postgres 性能最佳实践（TO authenticated + (select auth.uid())）
-- =============================================================================

-- 1. 任务列表表
create table if not exists public.task_lists (
  id uuid primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  name text not null,
  color text not null default '#1A73E8',
  sort_order integer not null default 0,
  is_default boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- 2. 主任务/日程表
create table if not exists public.tasks (
  id uuid primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  list_id uuid not null references public.task_lists(id) on delete cascade,
  title text not null,
  notes text not null default '',
  location text not null default '', -- 可选：考场/教室/活动地点
  start_date text,               -- 可选：限时窗口开始日期 YYYY-MM-DD
  start_time text,               -- 可选：限时窗口开始时间 HH:mm
  due_date text,                 -- 格式 YYYY-MM-DD（本地日期，避免跨时区漂移）
  due_time text,                 -- 格式 HH:mm（可选）
  tags jsonb not null default '[]'::jsonb, -- 任务标签（如 ["考试","作业","限时任务"]）
  reminders jsonb,               -- 可选：单任务独立提醒设置（覆写标签默认规则）
  repeat_rule text not null default 'none',
  is_starred boolean not null default false,
  is_completed boolean not null default false,
  completed_at timestamptz,
  sort_order integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- 3. 子任务表
create table if not exists public.subtasks (
  id uuid primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  task_id uuid not null references public.tasks(id) on delete cascade,
  title text not null,
  is_completed boolean not null default false,
  sort_order integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- 4. 课程表（支持单双周、自定义周次、教室、教师，多端同步）
create table if not exists public.courses (
  id uuid primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  name text not null,
  teacher text not null default '',
  location text not null default '',
  day_of_week integer not null check (day_of_week between 1 and 7),
  start_period integer not null check (start_period between 1 and 14),
  end_period integer not null check (end_period between 1 and 14),
  start_time text,
  end_time text,
  start_week integer not null default 1,
  end_week integer not null default 16,
  week_type text not null default 'all',
  weeks jsonb,
  color text not null default '#1A73E8',
  notes text not null default '',
  reminders jsonb,               -- 可选：单课程独立提醒设置（覆写课表默认规则）
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- 5. 用户学期、作息时间与 AI 助手配置（仅本人登录后通过 RLS 可读写）
create table if not exists public.user_settings (
  user_id uuid primary key references auth.users(id) on delete cascade,
  timetable_settings jsonb not null,
  ai_config jsonb,
  notification_settings jsonb,
  updated_at timestamptz not null default now()
);

-- 常用索引（含外键与 user_id 索引，避免 RLS 全表扫描）
create index if not exists idx_task_lists_user on public.task_lists(user_id, sort_order);
create index if not exists idx_tasks_user on public.tasks(user_id, sort_order);
create index if not exists idx_tasks_list on public.tasks(list_id);
create index if not exists idx_tasks_due on public.tasks(user_id, due_date);
create index if not exists idx_tasks_start_window on public.tasks(user_id, start_date, due_date) where start_date is not null;
create index if not exists idx_subtasks_user on public.subtasks(user_id);
create index if not exists idx_subtasks_task on public.subtasks(task_id, sort_order);
create index if not exists idx_courses_user on public.courses(user_id, day_of_week, start_period);

-- 自动维护 updated_at 时间戳（固定 search_path 满足 Supabase 安全审计）
create or replace function public.handle_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists trg_task_lists_updated_at on public.task_lists;
create trigger trg_task_lists_updated_at
  before update on public.task_lists
  for each row execute function public.handle_updated_at();

drop trigger if exists trg_tasks_updated_at on public.tasks;
create trigger trg_tasks_updated_at
  before update on public.tasks
  for each row execute function public.handle_updated_at();

drop trigger if exists trg_subtasks_updated_at on public.subtasks;
create trigger trg_subtasks_updated_at
  before update on public.subtasks
  for each row execute function public.handle_updated_at();

drop trigger if exists trg_courses_updated_at on public.courses;
create trigger trg_courses_updated_at
  before update on public.courses
  for each row execute function public.handle_updated_at();

drop trigger if exists trg_user_settings_updated_at on public.user_settings;
create trigger trg_user_settings_updated_at
  before update on public.user_settings
  for each row execute function public.handle_updated_at();

-- 单账号防灌水配额触发器（防止脚本刷爆 500MB 免费数据库，正常使用完全无感）
create or replace function public.enforce_user_row_quota()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  current_count integer;
begin
  if tg_table_name = 'task_lists' then
    if length(coalesce(new.name, '')) > 120 then
      raise exception '列表名称过长（最多 120 字）' using errcode = '22001';
    end if;
    if tg_op = 'INSERT' and not exists (select 1 from public.task_lists where id = new.id) then
      select count(*) into current_count from public.task_lists where user_id = new.user_id;
      if current_count >= 50 then
        raise exception '单账号最多创建 50 个任务列表' using errcode = '54000';
      end if;
    end if;
  elsif tg_table_name = 'tasks' then
    if length(coalesce(new.title, '')) > 500
       or length(coalesce(new.notes, '')) > 10000
       or length(coalesce(new.location, '')) > 200
       or octet_length(coalesce(new.reminders::text, '')) > 4096 then
      raise exception '任务内容超出长度限制' using errcode = '22001';
    end if;
    if tg_op = 'INSERT' and not exists (select 1 from public.tasks where id = new.id) then
      select count(*) into current_count from public.tasks where user_id = new.user_id;
      if current_count >= 2000 then
        raise exception '单账号最多保存 2000 条任务' using errcode = '54000';
      end if;
    end if;
  elsif tg_table_name = 'subtasks' then
    if length(coalesce(new.title, '')) > 500 then
      raise exception '子任务内容过长（最多 500 字）' using errcode = '22001';
    end if;
    if tg_op = 'INSERT' and not exists (select 1 from public.subtasks where id = new.id) then
      select count(*) into current_count from public.subtasks where user_id = new.user_id;
      if current_count >= 5000 then
        raise exception '单账号最多保存 5000 条子任务' using errcode = '54000';
      end if;
    end if;
  elsif tg_table_name = 'courses' then
    if length(coalesce(new.name, '')) > 200
       or length(coalesce(new.notes, '')) > 5000
       or octet_length(coalesce(new.reminders::text, '')) > 4096 then
      raise exception '课程内容超出长度限制' using errcode = '22001';
    end if;
    if tg_op = 'INSERT' and not exists (select 1 from public.courses where id = new.id) then
      select count(*) into current_count from public.courses where user_id = new.user_id;
      if current_count >= 300 then
        raise exception '单账号最多保存 300 门课程' using errcode = '54000';
      end if;
    end if;
  elsif tg_table_name = 'user_settings' then
    if octet_length(coalesce(new.timetable_settings::text, '')) > 32768
       or octet_length(coalesce(new.ai_config::text, '')) > 16384
       or octet_length(coalesce(new.notification_settings::text, '')) > 16384 then
      raise exception '配置数据超出大小限制' using errcode = '22001';
    end if;
  end if;
  return new;
end;
$$;

revoke all on function public.enforce_user_row_quota() from public;
grant execute on function public.enforce_user_row_quota() to authenticated;

drop trigger if exists trg_quota_task_lists on public.task_lists;
create trigger trg_quota_task_lists
  before insert or update on public.task_lists
  for each row execute function public.enforce_user_row_quota();

drop trigger if exists trg_quota_tasks on public.tasks;
create trigger trg_quota_tasks
  before insert or update on public.tasks
  for each row execute function public.enforce_user_row_quota();

drop trigger if exists trg_quota_subtasks on public.subtasks;
create trigger trg_quota_subtasks
  before insert or update on public.subtasks
  for each row execute function public.enforce_user_row_quota();

drop trigger if exists trg_quota_courses on public.courses;
create trigger trg_quota_courses
  before insert or update on public.courses
  for each row execute function public.enforce_user_row_quota();

drop trigger if exists trg_quota_user_settings on public.user_settings;
create trigger trg_quota_user_settings
  before insert or update on public.user_settings
  for each row execute function public.enforce_user_row_quota();

-- 显式授权 authenticated 角色访问 Data API（同时撤销 anon 直接表访问，确保登录隔离）
revoke all on public.task_lists, public.tasks, public.subtasks, public.courses, public.user_settings from anon;
grant select, insert, update, delete on public.task_lists, public.tasks, public.subtasks, public.courses, public.user_settings to authenticated;

-- 开启行级安全策略（RLS）：仅已登录用户可读写本人数据，使用 (select auth.uid()) 缓存提升性能
alter table public.task_lists enable row level security;
alter table public.tasks enable row level security;
alter table public.subtasks enable row level security;
alter table public.courses enable row level security;
alter table public.user_settings enable row level security;

drop policy if exists "Users manage own task_lists" on public.task_lists;
create policy "Users manage own task_lists"
  on public.task_lists
  for all
  to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

drop policy if exists "Users manage own tasks" on public.tasks;
create policy "Users manage own tasks"
  on public.tasks
  for all
  to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

drop policy if exists "Users manage own subtasks" on public.subtasks;
create policy "Users manage own subtasks"
  on public.subtasks
  for all
  to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

drop policy if exists "Users manage own courses" on public.courses;
create policy "Users manage own courses"
  on public.courses
  for all
  to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

drop policy if exists "Users manage own user_settings" on public.user_settings;
create policy "Users manage own user_settings"
  on public.user_settings
  for all
  to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

-- 开启 REPLICA IDENTITY FULL，确保跨设备删除时 Realtime 也能携带 user_id 实时推送
alter table public.task_lists replica identity full;
alter table public.tasks replica identity full;
alter table public.subtasks replica identity full;
alter table public.courses replica identity full;
alter table public.user_settings replica identity full;

-- 将所有表加入 Supabase Realtime 发布通道（幂等安全）
do $$
declare
  tbl text;
begin
  foreach tbl in array array['task_lists', 'tasks', 'subtasks', 'courses', 'user_settings']
  loop
    if not exists (
      select 1 from pg_publication_tables
      where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = tbl
    ) then
      execute format('alter publication supabase_realtime add table public.%I', tbl);
    end if;
  end loop;
end $$;
