// Controllable Web Speech API test doubles. Must be installed via addInitScript
// BEFORE page.goto() because js/game.js evaluates MIC_IDLE_HINT on script load.

export async function disableSpeechRecognition(page){
  await page.addInitScript(() => {
    delete window.SpeechRecognition;
    delete window.webkitSpeechRecognition;
  });
}

export async function installMockSpeechRecognition(page){
  await page.addInitScript(() => {
    const instances = [];
    let pendingStops = [];

    function makeResults(alternatives){
      const list = alternatives.map((transcript) => ({ transcript, confidence: 0.9 }));
      return [list];
    }

    function endInstance(inst){
      if(inst.ended) return;
      inst.ended = true;
      inst.started = false;
      if(typeof inst.onend === 'function') inst.onend();
    }

    const controller = {
      instances,
      deferStop: false,
      flushStop(){
        const batch = pendingStops;
        pendingStops = [];
        for(const inst of batch){
          endInstance(inst);
        }
      },
      emitResult(alternatives, instanceIndex = -1){
        const inst = instances.at(instanceIndex);
        if(!inst) throw new Error('No SpeechRecognition instance found');
        if(typeof inst._onresult === 'function'){
          inst._onresult({ results: makeResults(alternatives) });
        }
        endInstance(inst);
      },
      emitLateResult(instanceIndex, alternatives){
        const inst = instances[instanceIndex];
        if(!inst) throw new Error('No SpeechRecognition instance at index ' + instanceIndex);
        const detached = inst._onresult === null;
        // Invoke the captured handler even after stopListening() detached it so
        // the test verifies the turnId guard protects against late delivery too.
        const handler = inst._onresult || inst._capturedOnResult;
        if(typeof handler === 'function'){
          handler({ results: makeResults(alternatives) });
        }
        return { detached };
      },
      emitError(errorCode, instanceIndex = -1){
        const inst = instances.at(instanceIndex);
        if(!inst) throw new Error('No SpeechRecognition instance found');
        if(typeof inst.onerror === 'function'){
          inst.onerror({ error: errorCode });
        }
        endInstance(inst);
      }
    };

    class MockSpeechRecognition{
      constructor(){
        this.lang = '';
        this.interimResults = false;
        this.maxAlternatives = 1;
        this.started = false;
        this.stopped = false;
        this.aborted = false;
        this.ended = false;
        this._onresult = null;
        this._capturedOnResult = null;
        this.onerror = null;
        this.onend = null;
        instances.push(this);
      }

      get onresult(){
        return this._onresult;
      }

      set onresult(fn){
        this._onresult = fn;
        if(typeof fn === 'function') this._capturedOnResult = fn;
      }

      start(){
        this.started = true;
      }

      stop(){
        this.stopped = true;
        if(controller.deferStop){
          pendingStops.push(this);
          return;
        }
        // Microtask completes cleanly under page.clock.install() without waiting on fake timers.
        Promise.resolve().then(() => endInstance(this));
      }

      abort(){
        this.aborted = true;
        endInstance(this);
      }
    }

    window.__mockSpeech = controller;
    window.SpeechRecognition = MockSpeechRecognition;
    window.webkitSpeechRecognition = MockSpeechRecognition;
  });
}
