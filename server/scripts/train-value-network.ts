/**
 * train-value-network.ts
 *
 * Fase 5 del sistema de IA (ver CLAUDE.md): entrena la red de valor sobre un
 * dataset generado por `generate-training-data.ts` — MLP pequeña que predice
 * "probabilidad de que gane quien tiene el turno" a partir de `encodeState`.
 *
 * Uso:
 *   cd server
 *   npx tsx scripts/train-value-network.ts [--data ai-training/datasets/gen0.jsonl] [--out ai-training/models/gen0] [--epochs 30]
 */

import 'dotenv/config'
import * as fs from 'fs'
import * as path from 'path'
import * as tf from '@tensorflow/tfjs'
import { FEATURE_SIZE } from '../src/ai/encode'
import { saveModelToDisk } from '../src/ai/modelIO'

const args = process.argv.slice(2)
function argVal(name: string, def: string): string {
    const i = args.indexOf(name)
    return i === -1 ? def : args[i + 1]
}
const DATA_PATH = path.join(__dirname, '..', argVal('--data', 'ai-training/datasets/gen0.jsonl'))
const OUT_DIR = path.join(__dirname, '..', argVal('--out', 'ai-training/models/gen0'))
const EPOCHS = parseInt(argVal('--epochs', '30'))
const BATCH_SIZE = 64

interface Sample { features: number[]; label: number }

function loadDataset(filePath: string): Sample[] {
    const lines = fs.readFileSync(filePath, 'utf-8').split('\n').filter(l => l.trim().length > 0)
    return lines.map(l => JSON.parse(l) as Sample)
}

function buildModel(): tf.Sequential {
    const model = tf.sequential()
    model.add(tf.layers.dense({ units: 64, inputShape: [FEATURE_SIZE], activation: 'relu' }))
    model.add(tf.layers.dense({ units: 32, activation: 'relu' }))
    model.add(tf.layers.dense({ units: 1, activation: 'sigmoid' }))
    model.compile({ optimizer: tf.train.adam(0.001), loss: 'meanSquaredError', metrics: ['mse'] })
    return model
}

async function main() {
    console.log(`\nCargando dataset: ${DATA_PATH}`)
    const samples = loadDataset(DATA_PATH)
    console.log(`  ${samples.length} muestras, ${FEATURE_SIZE} features cada una`)
    if (samples.length === 0) throw new Error('Dataset vacío')

    // Barajar antes de partir train/val — el dataset está agrupado por
    // partida (todas las muestras de una partida seguidas), sin barajar la
    // validación no sería representativa.
    for (let i = samples.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [samples[i], samples[j]] = [samples[j], samples[i]]
    }

    const xs = tf.tensor2d(samples.map(s => s.features))
    const ys = tf.tensor2d(samples.map(s => [s.label]))

    const model = buildModel()
    model.summary()

    console.log(`\nEntrenando ${EPOCHS} epochs...`)
    await model.fit(xs, ys, {
        epochs: EPOCHS,
        batchSize: BATCH_SIZE,
        validationSplit: 0.1,
        callbacks: {
            onEpochEnd: (epoch, logs) => {
                console.log(`  epoch ${epoch + 1}/${EPOCHS} — loss: ${logs?.loss?.toFixed(4)} — val_loss: ${logs?.val_loss?.toFixed(4)}`)
            }
        }
    })

    await saveModelToDisk(model, OUT_DIR)
    console.log(`\nModelo guardado en: ${OUT_DIR}\n`)

    xs.dispose(); ys.dispose()
}

main().catch(err => { console.error(err); process.exit(1) })
