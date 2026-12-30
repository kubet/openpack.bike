import {describe,expect,test} from "bun:test";
import {requestErrorMessage,OFFLINE_MESSAGE} from "./netError";

describe("requestErrorMessage",()=>{
  test("an unreachable server reads as such in every browser",()=>{
    for(const message of ["Failed to fetch","Load failed","NetworkError when attempting to fetch resource."])expect(requestErrorMessage(new TypeError(message))).toBe(OFFLINE_MESSAGE);
  });
  test("a reply that is not JSON does not show the parser's message",()=>{
    let error:unknown;try{JSON.parse("<html>502 Bad Gateway</html>");}catch(e){error=e;}
    expect(requestErrorMessage(error)).not.toContain("JSON");
  });
  test("server messages and other errors pass through",()=>{
    expect(requestErrorMessage(new Error("Map tiles are unavailable right now."))).toBe("Map tiles are unavailable right now.");
    expect(requestErrorMessage(new TypeError("x is undefined"))).toBe("x is undefined");
  });
});
