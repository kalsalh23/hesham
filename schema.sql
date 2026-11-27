create extension if not exists "pgcrypto";

create table if not exists public.patients (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  phone text,
  age text,
  gender text,
  address text,
  chronic text,
  condition text,
  diagnosis text,
  labs text,
  prescription text,
  notes text,
  photo text,
  created_at timestamptz not null default now(),
  last_visit timestamptz
);

create table if not exists public.visits (
  id uuid primary key default gen_random_uuid(),
  patient_id uuid not null references public.patients(id) on delete cascade,
  visit_date date not null default current_date,
  vitals text,
  diagnosis text,
  prescription text,
  notes text,
  photo text,
  created_at timestamptz not null default now()
);

alter table public.patients enable row level security;
alter table public.visits enable row level security;

drop policy if exists "allow all patients" on public.patients;
create policy "allow all patients" on public.patients for all using (true) with check (true);

drop policy if exists "allow all visits" on public.visits;
create policy "allow all visits" on public.visits for all using (true) with check (true);

create index if not exists idx_visits_patient on public.visits(patient_id);

-- إضافة عمود التحاليل المجرأة لقواعد البيانات الموجودة مسبقاً
alter table public.patients add column if not exists labs text;
-- إضافة عمود الوصفة الطبية (نص) للمريض
alter table public.patients add column if not exists prescription text;
-- إضافة عمود التشخيص للمريض
alter table public.patients add column if not exists diagnosis text;
-- رقم الهاتف اختياري: إلغاء إلزاميته
alter table public.patients alter column phone drop not null;
-- العمر نصي حر (مثال: 3 أشهر أو 45 سنة)
alter table public.patients alter column age type text using age::text;

-- =====================================================
-- تخزين صور الوصفات في Supabase Storage بدل Base64 داخل الجدول
-- (يمنع امتلاء قاعدة البيانات وتوقف الإدخال عند ~1000 مريض)
-- =====================================================
insert into storage.buckets (id, name, public)
values ('prescriptions', 'prescriptions', true)
on conflict (id) do nothing;

-- سياسات الوصول لحاوية الصور (قراءة عامة + رفع/تعديل/حذف للمدير عبر anon key)
drop policy if exists "prescriptions public read" on storage.objects;
create policy "prescriptions public read" on storage.objects
  for select using (bucket_id = 'prescriptions');

drop policy if exists "prescriptions public insert" on storage.objects;
create policy "prescriptions public insert" on storage.objects
  for insert with check (bucket_id = 'prescriptions');

drop policy if exists "prescriptions public update" on storage.objects;
create policy "prescriptions public update" on storage.objects
  for update using (bucket_id = 'prescriptions') with check (bucket_id = 'prescriptions');

drop policy if exists "prescriptions public delete" on storage.objects;
create policy "prescriptions public delete" on storage.objects
  for delete using (bucket_id = 'prescriptions');
