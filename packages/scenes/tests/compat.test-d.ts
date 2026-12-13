import type { CallbackQueryUpdate, MessageUpdate } from '@puregram/api'
import { LastAction, scenes, StepScene, type SceneInterface, type StepContext } from '@puregram/scenes'
import { session } from '@puregram/session'
import type { Telegram } from 'puregram'

declare module '@puregram/scenes' {
  interface SceneState {
    compatAnswers: string[]
  }
}

declare function use (...values: unknown[]): void
declare function expectType<T> (value: T): void
declare const tg: Telegram

const wizard = new StepScene('compat-wizard', {
  steps: [
    async (context: StepContext) => {
      context.scene.state.compatAnswers = []
      await context.scene.step.next()
    },
    async (context) => {
      expectType<string[]>(context.scene.state.compatAnswers)
      await context.scene.leave()
    }
  ],
  enterHandler: async () => {},
  leaveHandler: async () => {}
})

expectType<SceneInterface>(wizard)

const withScenes = tg.extend(session()).extend(scenes({ scenes: [wizard] }))

expectType<boolean>(withScenes.scenes.has('compat-wizard'))
expectType<SceneInterface[]>(withScenes.scenes.all())
use(LastAction)

withScenes.onMessage(async (message: MessageUpdate) => {
  await message.scene.enter('compat-wizard')
  await message.scene.reenter()
  await message.scene.leave()
  expectType<string[]>(message.scene.state.compatAnswers)
  expectType<SceneInterface | undefined>(message.scene.current)
})

withScenes.onCallbackQuery((query: CallbackQueryUpdate) => {
  expectType<boolean>(query.scene.leaving)
})
