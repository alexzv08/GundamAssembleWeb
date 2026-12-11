/**
 * rng.ts
 *
 * Punto único de generación de números aleatorios del motor. Toda tirada de
 * dado que ocurre DENTRO de una función del motor (fuera de las que ya
 * recibían `diceRolls` como parámetro explícito, generados en gameEvents.ts)
 * debe pasar por aquí, recibiendo un `RngFn` inyectable en vez de llamar a
 * `Math.random()` directamente.
 *
 * Por qué: gameEvents.ts graba cada valor que produce el `rng` que le pasa
 * al motor (ver `persistReplay` / `ReplayLoggedAction.internalRolls`), para
 * que una partida sea reproducible al 100% reaplicando sus acciones — si
 * una función del motor tira dados por su cuenta con `Math.random()`, esos
 * valores no quedan grabados y la reproducción diverge del resultado real
 * (ver CLAUDE.md > "Sistema de IA" > Fase 0).
 *
 * El valor por defecto (`Math.random`) mantiene el comportamiento de siempre
 * para cualquier caller que no le dé importancia (self-play.ts, tests).
 */

export type RngFn = () => number

export function rollD10(rng: RngFn = Math.random): number {
    return Math.floor(rng() * 10) + 1
}
