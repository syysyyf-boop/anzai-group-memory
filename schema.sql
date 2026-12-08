-- anzai-group-memory 建表语句
-- 用法：psql "$DATABASE_URL" -f schema.sql
-- 不需要预先创建角色，所有表建在 public schema 下

SET client_encoding = 'UTF8';
SET standard_conforming_strings = on;
SET check_function_bodies = false;
SET xmloption = content;
SET client_min_messages = warning;
SET row_security = off;
SET default_tablespace = '';
SET default_table_access_method = heap;

CREATE TABLE public.qq_alias (
    scope text NOT NULL,
    qq bigint NOT NULL,
    name text NOT NULL,
    norm text NOT NULL,
    cnt integer DEFAULT 0 NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE public.qq_group_msg (
    id bigint NOT NULL,
    msg_id text,
    group_id bigint NOT NULL,
    sender_id bigint NOT NULL,
    sender_name text,
    content text,
    raw jsonb,
    created_at timestamp with time zone DEFAULT now()
);

CREATE SEQUENCE public.qq_group_msg_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public.qq_group_msg_id_seq OWNED BY public.qq_group_msg.id;

CREATE TABLE public.qq_job_runs (
    job text NOT NULL,
    day date NOT NULL,
    ok boolean DEFAULT true NOT NULL,
    detail jsonb,
    ran_at timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE public.qq_memory_v2 (
    id bigint NOT NULL,
    scope text NOT NULL,
    kind text DEFAULT 'observation'::text NOT NULL,
    subject text,
    subject_qq bigint,
    content text NOT NULL,
    importance integer DEFAULT 3 NOT NULL,
    confidence real DEFAULT 0.8 NOT NULL,
    source_msg_ids bigint[],
    first_seen date DEFAULT CURRENT_DATE,
    last_seen date DEFAULT CURRENT_DATE,
    version integer DEFAULT 1 NOT NULL,
    superseded_by bigint,
    archived boolean DEFAULT false NOT NULL,
    hit_count integer DEFAULT 0 NOT NULL,
    last_hit_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    vec real[],
    recurrence integer DEFAULT 1 NOT NULL,
    name_history text[],
    protected boolean DEFAULT false NOT NULL
);

CREATE SEQUENCE public.qq_memory_v2_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public.qq_memory_v2_id_seq OWNED BY public.qq_memory_v2.id;

CREATE TABLE public.qq_memv2_cursor (
    scope text NOT NULL,
    last_msg_id bigint DEFAULT 0 NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE public.qq_style_pool (
    id bigint NOT NULL,
    gid text NOT NULL,
    situation text NOT NULL,
    style text NOT NULL,
    norm text NOT NULL,
    hits integer DEFAULT 1 NOT NULL,
    first_seen date DEFAULT CURRENT_DATE NOT NULL,
    last_seen date DEFAULT CURRENT_DATE NOT NULL,
    active boolean DEFAULT false NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

CREATE SEQUENCE public.qq_style_pool_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public.qq_style_pool_id_seq OWNED BY public.qq_style_pool.id;

ALTER TABLE ONLY public.qq_group_msg ALTER COLUMN id SET DEFAULT nextval('public.qq_group_msg_id_seq'::regclass);
ALTER TABLE ONLY public.qq_memory_v2 ALTER COLUMN id SET DEFAULT nextval('public.qq_memory_v2_id_seq'::regclass);
ALTER TABLE ONLY public.qq_style_pool ALTER COLUMN id SET DEFAULT nextval('public.qq_style_pool_id_seq'::regclass);

ALTER TABLE ONLY public.qq_alias ADD CONSTRAINT qq_alias_pkey PRIMARY KEY (scope, qq, name);
ALTER TABLE ONLY public.qq_group_msg ADD CONSTRAINT qq_group_msg_msg_id_key UNIQUE (msg_id);
ALTER TABLE ONLY public.qq_group_msg ADD CONSTRAINT qq_group_msg_pkey PRIMARY KEY (id);
ALTER TABLE ONLY public.qq_job_runs ADD CONSTRAINT qq_job_runs_pkey PRIMARY KEY (job, day);
ALTER TABLE ONLY public.qq_memory_v2 ADD CONSTRAINT qq_memory_v2_pkey PRIMARY KEY (id);
ALTER TABLE ONLY public.qq_memv2_cursor ADD CONSTRAINT qq_memv2_cursor_pkey PRIMARY KEY (scope);
ALTER TABLE ONLY public.qq_style_pool ADD CONSTRAINT qq_style_pool_gid_norm_key UNIQUE (gid, norm);
ALTER TABLE ONLY public.qq_style_pool ADD CONSTRAINT qq_style_pool_pkey PRIMARY KEY (id);

CREATE INDEX idx_memv2_qq ON public.qq_memory_v2 USING btree (subject_qq);
CREATE INDEX idx_memv2_scope ON public.qq_memory_v2 USING btree (scope, kind, archived);
CREATE INDEX idx_memv2_subj ON public.qq_memory_v2 USING btree (scope, subject);
CREATE INDEX idx_qq_alias_norm ON public.qq_alias USING btree (scope, norm);
CREATE INDEX idx_qq_group_time ON public.qq_group_msg USING btree (group_id, created_at DESC);
