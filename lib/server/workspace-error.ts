export class IntelligenceError extends Error {
  constructor(message:string,public status=400){super(message);this.name="IntelligenceError";}
}
