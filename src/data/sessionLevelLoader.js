// The repository coalesces requests by course, version, level and language.
// Wait for INITIAL_SESSION or a login, keeping bundled lessons usable meanwhile.
export function authenticatedLevelLoader(auth,load){
  return (...args)=>new Promise((resolve,reject)=>{
    let token=null,attempted=null,inFlight=false,tries=0,timer,closed=false;
    function finish(){
      closed=true;
      clearTimeout(timer);
      subscription.unsubscribe();
    }
    function schedule(){
      clearTimeout(timer);
      // Never start a Supabase request inside its auth state callback.
      if(!closed&&token&&token!==attempted&&!inFlight)timer=setTimeout(run,0);
    }
    async function run(){
      if(closed||!token||token===attempted||inFlight)return;
      attempted=token;
      inFlight=true;
      tries++;
      try{
        const document=await load(...args);
        finish();
        resolve(document);
      }catch(error){
        inFlight=false;
        const expired=error?.status===401||['PGRST301','PGRST303','42501'].includes(error?.code);
        if(expired&&tries<2){schedule();return;}
        finish();
        reject(error);
      }
    }
    const {data:{subscription}}=auth.onAuthStateChange((event,session)=>{
      const valid=session?.user?.id&&!session.user.is_anonymous&&
        (!session.expires_at||session.expires_at*1000>Date.now());
      token=event!=='SIGNED_OUT'&&valid?session.access_token:null;
      if(!token)attempted=null;
      schedule();
    });
  });
}
