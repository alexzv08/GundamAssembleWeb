/**
 * modelIO.ts — Fase 5 del sistema de IA (ver CLAUDE.md > "Sistema de IA").
 *
 * Guardar/cargar un `tf.LayersModel` en disco usando SOLO `@tensorflow/tfjs`
 * (JS puro, sin bindings nativos — ver CLAUDE.md sobre por qué no se pudo
 * instalar `@tensorflow/tfjs-node` en esta máquina: necesita Visual Studio
 * Build Tools con C++, que no está instalado). El paquete puro no trae
 * manejador de guardado/carga para el sistema de archivos de Node (eso es
 * justamente lo que aporta `tfjs-node`) — así que se implementa a mano con
 * `tf.io.withSaveHandler` / `tf.io.fromMemory`, escribiendo la topología+specs
 * como JSON y los pesos como un `.bin` binario, en dos archivos separados
 * dentro de `dir`.
 */

import * as tf from '@tensorflow/tfjs'
import * as fs from 'fs'
import * as path from 'path'

export async function saveModelToDisk(model: tf.LayersModel, dir: string): Promise<void> {
    fs.mkdirSync(dir, { recursive: true })
    let artifacts: tf.io.ModelArtifacts | null = null
    await model.save(tf.io.withSaveHandler(async a => {
        artifacts = a
        return { modelArtifactsInfo: { dateSaved: new Date(), modelTopologyType: 'JSON' } }
    }))
    if (!artifacts) throw new Error('No se pudieron generar los artifacts del modelo')
    const { weightData, ...rest } = artifacts as tf.io.ModelArtifacts
    fs.writeFileSync(path.join(dir, 'model.json'), JSON.stringify(rest))
    fs.writeFileSync(path.join(dir, 'weights.bin'), Buffer.from(weightData as ArrayBuffer))
}

export async function loadModelFromDisk(dir: string): Promise<tf.LayersModel> {
    const rest = JSON.parse(fs.readFileSync(path.join(dir, 'model.json'), 'utf-8'))
    const weightsBuffer = fs.readFileSync(path.join(dir, 'weights.bin'))
    // Un Buffer de Node es una vista sobre un ArrayBuffer que puede ser más
    // grande que el propio Buffer (pooling interno) — hay que recortarlo
    // exactamente al rango real, si no tf.io.fromMemory lee basura al final.
    const weightData = weightsBuffer.buffer.slice(
        weightsBuffer.byteOffset,
        weightsBuffer.byteOffset + weightsBuffer.byteLength
    )
    const artifacts: tf.io.ModelArtifacts = { ...rest, weightData }
    return tf.loadLayersModel(tf.io.fromMemory(artifacts))
}
