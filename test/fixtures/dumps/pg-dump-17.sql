--
-- PostgreSQL database dump
--

\restrict G470ZeH0iJYdFhfsihOzMjmUv8YKcrCRncu6CC4gNcBkwtFmEcAh3p8BloIZo7p

-- Dumped from database version 17.12
-- Dumped by pg_dump version 17.12

SET statement_timeout = 0;
SET lock_timeout = 0;
SET idle_in_transaction_session_timeout = 0;
SET transaction_timeout = 0;
SET client_encoding = 'UTF8';
SET standard_conforming_strings = on;
SELECT pg_catalog.set_config('search_path', '', false);
SET check_function_bodies = false;
SET xmloption = content;
SET client_min_messages = warning;
SET row_security = off;

SET default_tablespace = '';

SET default_table_access_method = heap;

--
-- Name: entries; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.entries (
    id integer NOT NULL,
    title character varying(255) NOT NULL,
    body text,
    created_at timestamp without time zone DEFAULT now() NOT NULL
);


--
-- Name: entries_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.entries_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: entries_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.entries_id_seq OWNED BY public.entries.id;


--
-- Name: entry_meta; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.entry_meta (
    entry_id integer NOT NULL,
    meta_key character varying(64) NOT NULL,
    meta_value jsonb
);


--
-- Name: entries id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.entries ALTER COLUMN id SET DEFAULT nextval('public.entries_id_seq'::regclass);


--
-- Data for Name: entries; Type: TABLE DATA; Schema: public; Owner: -
--

COPY public.entries (id, title, body, created_at) FROM stdin;
1	Grüße aus Wien	Umlauts äöü and an emoji 🚀	2026-12-01 10:00:00
2	It's "quoted"; with a semicolon	line one\nline two with a back\\slash	2026-12-02 11:30:00
3	-- not a comment	/* not a comment either */ \\connect db	2026-12-03 12:45:00
\.


--
-- Data for Name: entry_meta; Type: TABLE DATA; Schema: public; Owner: -
--

COPY public.entry_meta (entry_id, meta_key, meta_value) FROM stdin;
1	tags	["a", "b"]
2	draft	true
\.


--
-- Name: entries_id_seq; Type: SEQUENCE SET; Schema: public; Owner: -
--

SELECT pg_catalog.setval('public.entries_id_seq', 3, true);


--
-- Name: entries entries_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.entries
    ADD CONSTRAINT entries_pkey PRIMARY KEY (id);


--
-- Name: entry_meta entry_meta_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.entry_meta
    ADD CONSTRAINT entry_meta_pkey PRIMARY KEY (entry_id, meta_key);


--
-- Name: entries_title; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX entries_title ON public.entries USING btree (title);


--
-- Name: entry_meta entry_meta_entry_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.entry_meta
    ADD CONSTRAINT entry_meta_entry_id_fkey FOREIGN KEY (entry_id) REFERENCES public.entries(id) ON DELETE CASCADE;


--
-- PostgreSQL database dump complete
--

\unrestrict G470ZeH0iJYdFhfsihOzMjmUv8YKcrCRncu6CC4gNcBkwtFmEcAh3p8BloIZo7p

