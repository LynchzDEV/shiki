import { describe, expect, test } from 'bun:test'
import { askTokens, lastAsk, parseAskBlock } from '../client/ask-block'

const fence = (info: string, body: string): string => `\`\`\`${info}\n${body}\n\`\`\``

describe('parseAskBlock', () => {
  test('a question with choices', () => {
    expect(parseAskBlock('{"question":"Which one?","choices":["Red","Blue"]}')).toEqual({ question: 'Which one?', choices: ['Red', 'Blue'] })
  })

  test('a question without choices', () => {
    expect(parseAskBlock('{"question":"What is your name?"}')).toEqual({ question: 'What is your name?', choices: [] })
  })

  test('bad JSON, a missing question or a wrong shape is not a question', () => {
    expect(parseAskBlock('{question: "x"}')).toBeNull()
    expect(parseAskBlock('{"choices":["a"]}')).toBeNull()
    expect(parseAskBlock('["a"]')).toBeNull()
    expect(parseAskBlock('null')).toBeNull()
    expect(parseAskBlock('{"question":"x","choices":"a"}')).toBeNull()
    expect(parseAskBlock('{"question":"x","choices":[1]}')).toBeNull()
  })

  test('limits: question 1 to 500 characters, at most 6 choices of 1 to 200 characters', () => {
    expect(parseAskBlock('{"question":"   "}')).toBeNull()
    expect(parseAskBlock(JSON.stringify({ question: 'q'.repeat(500) }))).not.toBeNull()
    expect(parseAskBlock(JSON.stringify({ question: 'q'.repeat(501) }))).toBeNull()
    expect(parseAskBlock(JSON.stringify({ question: 'q', choices: ['1', '2', '3', '4', '5', '6'] }))?.choices).toHaveLength(6)
    expect(parseAskBlock(JSON.stringify({ question: 'q', choices: ['1', '2', '3', '4', '5', '6', '7'] }))).toBeNull()
    expect(parseAskBlock(JSON.stringify({ question: 'q', choices: ['c'.repeat(200)] }))).not.toBeNull()
    expect(parseAskBlock(JSON.stringify({ question: 'q', choices: ['c'.repeat(201)] }))).toBeNull()
  })

  test('more than 6 choices is not a question even when duplicates or blanks would bring it under 6', () => {
    expect(parseAskBlock(JSON.stringify({ question: 'q', choices: ['1', '2', '3', '4', '5', '6', '6'] }))).toBeNull()
    expect(parseAskBlock(JSON.stringify({ question: 'q', choices: ['1', '2', '3', '4', '5', '6', ''] }))).toBeNull()
  })

  test('trims text and drops empty and duplicate choices', () => {
    expect(parseAskBlock(JSON.stringify({ question: '  Pick  ', choices: [' A ', '', '  ', 'A', 'B'] }))).toEqual({ question: 'Pick', choices: ['A', 'B'] })
  })

  test('HTML in the question stays plain text', () => {
    expect(parseAskBlock(JSON.stringify({ question: '<img src=x onerror=alert(1)>' }))?.question).toBe('<img src=x onerror=alert(1)>')
  })
})

describe('askTokens and lastAsk', () => {
  const body = '{"question":"Go?","choices":["Yes","No"]}'

  test('a top-level ask fence is found with its token index', () => {
    const { tokens, asks } = askTokens(`Intro\n\n${fence('ask', body)}`)
    expect(asks).toHaveLength(1)
    expect(tokens[asks[0]!.index]!.type).toBe('code')
    expect(asks[0]!.ask).toEqual({ question: 'Go?', choices: ['Yes', 'No'] })
  })

  test('"ask extra", "ASK", indented code and nested fences are not ask blocks', () => {
    expect(askTokens(fence('ask extra', body)).asks).toEqual([])
    expect(askTokens(fence('ASK', body)).asks).toEqual([])
    expect(askTokens(`    ${body}`).asks).toEqual([])
    expect(askTokens(`- item\n\n  ${fence('ask', body).split('\n').join('\n  ')}`).asks).toEqual([])
    expect(askTokens(`> ${fence('ask', body).split('\n').join('\n> ')}`).asks).toEqual([])
  })

  test('other fences and invalid ask bodies are ignored', () => {
    expect(askTokens(`${fence('ts', body)}\n\n${fence('ask', 'not json')}`).asks).toEqual([])
  })

  test('lastAsk picks the last valid question', () => {
    expect(lastAsk(`${fence('ask', '{"question":"First?"}')}\n\n${fence('ask', '{"question":"Second?"}')}\n\n${fence('ask', 'broken')}`)?.question).toBe('Second?')
    expect(lastAsk('No question here.')).toBeNull()
  })
})
