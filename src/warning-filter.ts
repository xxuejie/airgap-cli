process.on('warning', (warning) => {
  if (warning.name === 'DeprecationWarning' && warning.message.includes('Buffer()')) {
    return
  }
  console.warn(warning)
})
