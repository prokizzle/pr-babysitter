// Starts the plugin. The program runs this file as a process of its own.
import { servePlugin } from '../../protocol/serve.js'
import { createForge } from './forge.js'

const VERSION = '0.1.0'

servePlugin('forge', 'github', VERSION, createForge(process.env))
