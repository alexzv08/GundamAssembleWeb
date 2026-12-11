-- Fase 0 del sistema de IA (ver CLAUDE.md > "Sistema de IA — roadmap y arquitectura")
-- Ejecutar manualmente en el SQL editor de Supabase.

create table if not exists game_replays (
  id            uuid primary key default gen_random_uuid(),
  room_id       text not null,
  created_at    timestamptz not null default now(),
  finished_at   timestamptz,
  player1_name  text,
  player2_name  text,
  map_id        text not null default 'DemoMap',
  initial_state jsonb not null,   -- GameState completo justo al empezar Fase 1 (post CONFIRM_SETUP)
  actions       jsonb not null,   -- [{ action, diceRolls, playerId, ts }, ...] en el orden en que se aplicaron
  winner        text,             -- 'player1' | 'player2' | null (empate/otro)
  win_reason    text
);

create index if not exists game_replays_room_id_idx on game_replays (room_id);
create index if not exists game_replays_created_at_idx on game_replays (created_at desc);

-- RLS: esta tabla solo la escribe/lee el servidor con la service_role key,
-- nunca el cliente directamente. Se deja RLS activado sin políticas para
-- bloquear cualquier acceso vía la anon key.
alter table game_replays enable row level security;
