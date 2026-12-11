// Barra de progreso para las simulaciones (duelo, self-play, torneo).
// En una terminal se redibuja en la misma línea; redirigida a un archivo escribe una línea
// cada 5 % (así se puede seguir con tail mientras corre).
const WIDTH = 24

function fmt(ms: number): string {
    const s = Math.round(ms / 1000)
    if (s < 60) return `${s} s`
    const m = Math.floor(s / 60)
    return m < 60 ? `${m} min ${s % 60} s` : `${Math.floor(m / 60)} h ${m % 60} min`
}

export function progressBar(total: number, label = '') {
    const t0 = Date.now()
    const tty = !!process.stderr.isTTY
    let lastStep = -1
    function line(done: number, extra: string): string {
        const frac = total ? done / total : 1
        const full = Math.round(frac * WIDTH)
        const elapsed = Date.now() - t0
        const eta = done ? elapsed / done * (total - done) : 0
        return `${label ? label + ' ' : ''}[${'█'.repeat(full)}${'░'.repeat(WIDTH - full)}] ${done}/${total} · ${Math.round(frac * 100)} %` +
            (done < total ? ` · quedan ≈${fmt(eta)}` : ` · ${fmt(elapsed)}`) + (extra ? ` · ${extra}` : '')
    }
    return {
        // `extra`: dato a mostrar al lado (p. ej. el % de victorias hasta ahora)
        update(done: number, extra = '') {
            if (tty) {
                process.stderr.write(`\r${line(done, extra)}\x1b[K`)
                if (done >= total) process.stderr.write('\n')
                return
            }
            const step = Math.floor(done / total * 20)
            if (step !== lastStep || done >= total) { lastStep = step; console.log(line(done, extra)) }
        },
    }
}
