const noise = `
float hash(vec3 p) {
  p = fract(p * .3183099 + vec3(.1,.17,.23));
  p *= 17.;
  return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
}
float noise(vec3 p) {
  vec3 i=floor(p), f=fract(p);
  f=f*f*(3.-2.*f);
  return mix(mix(mix(hash(i),hash(i+vec3(1,0,0)),f.x),
                 mix(hash(i+vec3(0,1,0)),hash(i+vec3(1,1,0)),f.x),f.y),
             mix(mix(hash(i+vec3(0,0,1)),hash(i+vec3(1,0,1)),f.x),
                 mix(hash(i+vec3(0,1,1)),hash(i+vec3(1,1,1)),f.x),f.y),f.z);
}
float fbm(vec3 p) {
  float sum=0., amp=.53;
  for(int i=0;i<5;i++){sum+=amp*noise(p);p=p*2.07+vec3(2.6,8.7,4.4);amp*=.49;}
  return sum;
}
`;

// The same upper-left key is used on geological relief, the dust disk and crystal faces.
export const keyLight = 'normalize(vec3(-.76,.55,.30))';

export const skyVertex = `
varying vec2 vUv;
void main(){vUv=uv;gl_Position=vec4(position.xy,1.,1.);}
`;

export const skyFragment = `
varying vec2 vUv;
uniform float aspect, time;
uniform vec2 drift;
${noise}
vec3 galaxy(vec2 p, vec2 center, float angle, float scale, float seed) {
  p-=center;
  p=mat2(cos(angle),-sin(angle),sin(angle),cos(angle))*p;
  p*=vec2(scale,scale*2.65);
  float r=length(p);
  if (r > 2.45) return vec3(0.);
  float dust=fbm(vec3(p*4.3,seed));
  float fibres=fbm(vec3(p*vec2(5.8,11.8),seed+4.));
  float wind=2.*atan(p.y,p.x)-log(r+.055)*4.2+1.4*(dust-.48);
  float arms=pow(.5+.5*cos(wind),3.);
  float threads=pow(.5+.5*cos(wind-1.+.31*sin(17.*r)),6.);
  float ion=pow(max(0.,fibres-.27)*1.67,1.5);
  float lanes=pow(.5+.5*sin(wind-.4),7.)*smoothstep(.11,.91,r);
  float disc=exp(-1.67*r)*(1.-smoothstep(1.33,2.45,r));
  vec3 glow=mix(vec3(.19,.22,.76),vec3(.81,.32,.80),smoothstep(.34,.68,dust));
  vec3 spiral=glow*disc*(.18+1.09*arms+.39*threads)*(.20+.80*ion)*(1.-lanes*.43);
  vec3 embers=disc*arms*pow(ion,3.)*vec3(.42,.15,.32);
  float bulge=exp(-4.7*length(p*vec2(.83,1.2)));
  float heart=exp(-12.5*r);
  return spiral+embers+bulge*vec3(.92,.43,.72)+heart*vec3(1.15,1.04,.90);
}
void main() {
  vec2 uv=vUv+drift;
  vec2 p=(uv-.5)*vec2(aspect,1.);
  vec3 pos=vec3(p*vec2(5.1,7.3),time*.009);
  float bend=fbm(pos*.66+vec3(2.4,6.,1.));
  float n=fbm(pos+vec3(bend*2.1,-bend*3.4,2.));
  float fil=fbm(pos*2.45+vec3(n*2.5,-n*2.,2.7));
  float upperAxis=p.y-.49-.39*p.x+.060*sin(p.x*7.5)+.24*(bend-.46);
  float upper=exp(-pow(upperAxis*7.45,2.)) * (1.-smoothstep(-.27,.34,p.x));
  float lower=exp(-pow((p.y+.49-p.x*.34+.067*sin(p.x*6.))*6.4,2.));
  lower*=.39+.61*smoothstep(-.07,.60,p.x);
  float veil=pow(max(0.,n*.65+fil*.35-.28)*1.58,2.4);
  float strands=pow(max(0.,fil-.39)*2.16,2.0);
  float upperFilament=exp(-pow((upperAxis+.034+.05*(n-.49))*21.,2.))*upper;
  float lowAxis=p.y+.51-.28*p.x+.060*sin(p.x*6.+1.1)+.22*(bend-.48);
  float horizon=exp(-pow(lowAxis*6.7,2.))*(1.-smoothstep(-.29,.46,p.x));
  float horizonFilament=exp(-pow((lowAxis-.027+.07*(fil-.45))*18.,2.))*horizon;
  float bridge=exp(-pow((p.y+.29-.40*p.x+.055*sin(6.8*p.x))*8.,2.));
  bridge*=smoothstep(-aspect*.27,aspect*.15,p.x);
  vec2 highCluster=(p-vec2(-aspect*.02,.30))*vec2(9.,17.);
  vec2 rightCluster=(p-vec2(aspect*.26,-.07))*vec2(7.8,13.5);
  highCluster.y-=highCluster.x*.35;
  rightCluster.y-=rightCluster.x*.65;
  float clusterDust=pow(max(0.,.55*fil+.45*n-.24)*1.60,2.);
  vec3 color=vec3(.010,.016,.035);
  color+=veil*(upper*1.18+lower*.81)*mix(vec3(.10,.24,.63),vec3(.57,.19,.65),smoothstep(.49,.72,n));
  color+=strands*(upper*.78+lower*.45)*mix(vec3(.075,.19,.54),vec3(.39,.12,.56),smoothstep(.43,.66,bend));
  color+=upperFilament*(.13+strands*.94)*mix(vec3(.16,.36,.89),vec3(.69,.25,.88),smoothstep(.36,.67,n));
  color+=horizon*veil*mix(vec3(.16,.39,.89),vec3(.41,.20,.72),smoothstep(.33,.68,bend))*.76;
  color+=horizonFilament*(.115+.37*strands)*mix(vec3(.13,.47,.95),vec3(.59,.22,.74),smoothstep(.42,.67,fil));
  color+=bridge*(veil*.38+strands*.31)*mix(vec3(.062,.20,.43),vec3(.25,.12,.43),smoothstep(.45,.67,n));
  color+=clusterDust*(exp(-dot(highCluster,highCluster))*vec3(.19,.18,.48)
    +exp(-dot(rightCluster,rightCluster))*vec3(.11,.23,.50));
  color+=galaxy(p,vec2(-aspect*.372,.352),.44,5.1,1.71)*1.13;
  color+=galaxy(p,vec2(aspect*.225,-.347),.50,8.6,3.1)*.91;
  float grain=hash(vec3(floor(gl_FragCoord.xy),1.));
  color+=(grain-.5)*.008;
  gl_FragColor=vec4(color,1.);
}
`;

export const starVertex = `
attribute vec3 seeds;
attribute float clustered;
uniform float time, ratio, aspect;
varying vec4 light;
varying float flare;
void main() {
  vec3 point=position;
  float beacon=step(1.5,clustered);
  float cloud=min(1.,clustered)*(1.-beacon);
  point.x*=mix(1.,aspect,min(clustered,1.));
  vec4 view=modelViewMatrix*vec4(point,1.);
  gl_Position=projectionMatrix*view;
  float brightness=.89+.11*sin(seeds.x*120.+time*(.45+seeds.y));
  flare=max(pow(seeds.z,39.)*mix(1.,.31,cloud),beacon*.93);
  gl_PointSize=ratio*(mix(1.22,.96,cloud)+seeds.y*1.63+24.*flare+11.*beacon);
  vec3 color=mix(vec3(.37,.59,1.),vec3(1.,.88,.96),seeds.x);
  color=mix(color,vec3(.68,.66,1.),cloud*.34);
  color=mix(color,mix(vec3(.28,.75,1.48),vec3(.52,.44,1.32),seeds.x*.56),beacon);
  light=vec4(color,(.28+.71*seeds.y+.88*flare)*brightness*mix(1.,.91,cloud));
}
`;

export const softPoint = `
varying vec4 light;
varying float flare;
void main(){
  vec2 p=abs(gl_PointCoord-.5)*2.;
  float r=length(p);
  float halo=exp(-r*r*7.)*(1.-smoothstep(.55,1.,r));
  float core=exp(-r*r*39.);
  float ray=(.08+.55*flare)*(exp(-p.x*28.-p.y*3.7)+exp(-p.y*28.-p.x*3.7));
  gl_FragColor=vec4(light.rgb,light.a*(halo*.48+core*.96+ray));
}
`;

export const clusterVertex = `
attribute vec3 seeds;
uniform float time, ratio, opacity, scatter;
varying vec4 light;
varying float pearl;
void main(){
  float a=seeds.x, b=seeds.y, c=seeds.z;
  vec3 p=position;
  float flow=time*(.50+.28*c);
  p+=vec3(sin(p.y*7.+flow+b),sin(p.z*5.+flow*.82+a),cos(p.x*7.-flow))*(.027+.045*b);
  p+=vec3(sin(a*50.+flow),cos(c*68.+flow),sin(b*66.-flow))*.032*c;
  vec4 view=modelViewMatrix*vec4(p,1.);
  gl_Position=projectionMatrix*view;
  float near=smoothstep(-.72,.50,p.z);
  float pulse=.71+.29*sin(time*(1.+b*1.4)+a*70.);
  pearl=step(.983,fract(a*97.+c*51.));
  gl_PointSize=ratio*clamp((1.+pow(c,2.6)*2.36+2.28*pearl)*24./-view.z*(.77+.35*near),.7,18.);
  float stream=p.y-p.x*.44 + .25*sin(p.x*5.8) + .22*p.z;
  float warmth=exp(-abs(stream)*3.8);
  vec3 cool=mix(vec3(.32,.22,1.04),vec3(1.05,.34,.88),smoothstep(.15,.77,b+.2*p.y));
  vec3 warm=mix(vec3(1.06,.25,.055),vec3(1.18,.77,.30),c);
  vec3 energy=mix(cool,warm,smoothstep(.25,.76,warmth));
  vec3 shatter=mix(vec3(.28,.54,1.05),vec3(.82,.27,1.02),smoothstep(.23,.82,a));
  float nearCore=exp(-length(p)*3.5);
  vec3 color=mix(energy,mix(shatter,vec3(1.05,.59,1.23),nearCore),scatter);
  vec3 filament=p-vec3(.14,.11,.13);
  float ridge=exp(-pow((p.y-p.x*.68+.03)*8.6,2.))*exp(-length(filament)*1.2);
  float lilac=exp(-dot(p-vec3(.37,.48,.10),p-vec3(.37,.48,.10))*8.4);
  color=mix(color,color+vec3(.62,.28,.07)*ridge+vec3(.34,.09,.48)*lilac,1.-scatter);
  color=mix(color,vec3(1.38,1.20,1.08),pearl*.78);
  float mass=mix(.31,.92,near)*pulse*(.29+.75*pow(c,1.8));
  light=vec4(color, opacity*mass*(1.+pearl*.62));
}
`;

export const shardVertex = `
attribute vec4 drift;
uniform float time;
varying vec3 local, sight;
varying float palette;
void main(){
  float theta=time*(.64+drift.x)+drift.y;
  vec3 p=position;
  p.xy=mat2(cos(theta),sin(theta),-sin(theta),cos(theta))*p.xy;
  vec4 w=instanceMatrix*vec4(p,1.);
  w.xyz+=vec3(sin(theta),cos(theta*.8),sin(theta*.7))*drift.z;
  vec4 view=modelViewMatrix*w;
  local=position;
  sight=view.xyz;
  palette=drift.w;
  gl_Position=projectionMatrix*view;
}
`;

export const shardFragment = `
uniform float opacity;
varying vec3 local, sight;
varying float palette;
void main(){
  vec3 n=normalize(cross(dFdx(sight),dFdy(sight)));
  float key=max(dot(n,${keyLight}),0.);
  float silver=pow(max(0.,dot(n,normalize(vec3(-.42,.59,.72)))),14.);
  float rim=pow(1.-max(0.,dot(n,normalize(-sight))),2.8);
  vec3 tint=mix(vec3(.15,.43,1.),vec3(.86,.29,.90),smoothstep(.12,.85,palette));
  tint=mix(tint,vec3(1.,.56,.27),smoothstep(.83,.99,palette));
  vec3 color=tint*(.26+.79*key)+rim*tint*.49+silver*vec3(.75,.83,1.04);
  color+=tint*.14*smoothstep(.06,.72,abs(local.y));
  gl_FragColor=vec4(color,opacity);
}
`;

export const crystalVertex = `
attribute vec3 corners;
varying vec3 local, eye, edge;
void main(){
  local=position;
  edge=corners;
  vec4 view=modelViewMatrix*vec4(position,1.);
  eye=-view.xyz;
  gl_Position=projectionMatrix*view;
}
`;

export const crystalFragment = `
uniform float opacity, time, rear;
varying vec3 local, eye, edge;
void main(){
  vec3 n=normalize(cross(dFdx(eye),dFdy(eye)));
  vec3 v=normalize(eye);
  vec3 refractRay=refract(-v,n,.70);
  float angular=max(dot(n,${keyLight}),0.);
  float fresnel=pow(1.-max(0.,dot(n,v)),2.5);
  float shine=pow(max(0.,dot(n,normalize(v+${keyLight}))),19.);
  vec3 optical=local*.66+refractRay*.48;
  float grain=.5+.5*sin(optical.x*9.+optical.z*6.-optical.y*8.);
  float depth=clamp(1.-length(optical)*.62,.0,1.);
  float split=.5+.5*sin(optical.x*5.7+optical.y*9.+n.y*4.);
  vec3 sapphire=mix(vec3(.035,.14,.63),vec3(.30,.18,.75),split);
  vec3 color=sapphire*(.42+depth*.40+grain*.19);
  color+=vec3(.32,.62,1.18)*angular*.85;
  color+=vec3(.69,.80,1.04)*fresnel*(.21+.49*angular);
  color+=vec3(1.36,1.48,1.62)*shine*.98;
  vec3 width=fwidth(edge);
  vec3 ramp=smoothstep(width*.18,width*1.35,edge);
  float bevel=1.-min(min(ramp.x,ramp.y),ramp.z);
  float hot=.24+.76*max(angular,.66*fresnel);
  float crossLight=pow(max(0.,sin(optical.x*18.+optical.z*14.-optical.y*9.)),8.);
  float prism=pow(max(0.,cos(optical.x*24.+optical.y*17.+optical.z*9.)),15.);
  color+=vec3(.16,.25,.50)*crossLight*depth*(.39+.61*angular);
  color+=mix(vec3(.21,.41,.75),vec3(.46,.21,.65),split)*prism*depth*angular*.44;
  float corner=smoothstep(.87,.995,max(max(edge.x,edge.y),edge.z));
  float lightRoute=pow(.5+.5*cos(dot(local,vec3(8.1,-10.6,8.))-.56*time),8.);
  float equator=exp(-pow((local.y+.19*local.x+.11*local.z)*6.8,2.));
  float conduction=bevel*(.31+.69*lightRoute)*(.66+.39*equator);
  color+=mix(vec3(.29,.60,1.23),vec3(1.04,1.15,1.55),hot)*conduction*(.68+.82*angular);
  float spark=corner*(.21+.79*lightRoute)*(.26+.88*hot)*(.42+.58*equator);
  color+=vec3(1.20,1.36,1.61)*spark;
  float transmission=mix(.49+.43*max(max(fresnel,shine),conduction*.87),.46,rear);
  gl_FragColor=vec4(color,opacity*transmission);
}
`;

export const facetSparkVertex = `
uniform float ratio;
varying float glint;
void main() {
  vec4 view=modelViewMatrix*vec4(position,1.);
  vec3 n=normalize(normalMatrix*normalize(position));
  vec3 eye=normalize(-view.xyz);
  float facing=max(0.,dot(n,eye));
  float hit=max(0.,dot(n,normalize(eye+${keyLight})));
  glint=pow(hit,21.)*smoothstep(.04,.49,facing);
  gl_Position=projectionMatrix*view;
  gl_PointSize=ratio*clamp((.45+glint*.55)*218./-view.z,2.,46.);
}
`;

export const facetSparkFragment = `
varying float glint;
void main() {
  vec2 p=abs(gl_PointCoord-.5)*2.;
  float radial=dot(p,p);
  float center=exp(-radial*63.);
  float beam=exp(-p.x*47.-p.y*5.3)+exp(-p.y*55.-p.x*4.6);
  float mist=exp(-radial*9.);
  float strength=(center*.88+beam*.21+mist*.29)*glint;
  gl_FragColor=vec4(.88,1.02,1.32,strength);
}
`;

export const surfaceVertex = `
varying vec3 normalView, local, eye;
void main(){
  local=normalize(position);
  normalView=normalize(normalMatrix*normal);
  vec4 view=modelViewMatrix*vec4(position,1.);
  eye=-view.xyz;
  gl_Position=projectionMatrix*view;
}
`;

export const planetFragment = `
uniform float time, opacity, coverage, worldStyle;
uniform vec3 geology, tint, worldTraits;
uniform vec2 clouds;
varying vec3 normalView, local, eye;
${noise}
void main(){
  vec3 key=${keyLight};
  vec3 n=normalize(normalView);
  vec3 view=normalize(eye);
  float incidence=dot(n,key);
  float day=smoothstep(-.08,.86,incidence);
  float diffuse=pow(max(incidence,0.),.74);
  float rim=pow(1.-max(dot(n,view),0.),3.8);
  vec3 p=local*worldTraits.x+geology;
  vec3 warp=vec3(noise(p+2.1),noise(p-3.2),noise(p+7.7))-.5;
  float basin=fbm(p+warp*1.34);
  float relief=fbm(p*3.05+warp*2.2);
  float grain=noise(p*26.);
  float terraces=smoothstep(.395,.53,basin+relief*.09-.043-worldTraits.y);
  float ridge=1.-smoothstep(.032,.14,abs(relief-.49));
  float fractured=smoothstep(.49,.76,relief)*terraces;
  vec3 rock=mix(vec3(.075,.145,.235),vec3(.25,.35,.47),terraces);
  rock=mix(rock,vec3(.49,.45,.37),fractured*.82);
  vec2 slope=vec2(dFdx(relief),dFdy(relief));
  float slopeLight=clamp(dot(slope,vec2(-.67,.44)) / max(.007,length(fwidth(p))),-.35,.35);
  rock*=.68+.33*relief+.16*grain+.20*ridge*terraces+.33*slopeLight;
  float coast=(1.-smoothstep(.013,.071,abs(basin-.427)))*(.42+.58*relief);
  rock+=vec3(.055,.075,.087)*coast;
  vec3 weather=p*clouds.x+warp*2.+vec3(0.,time*.010,time*.007);
  float cloud=smoothstep(clouds.y,clouds.y+.19,fbm(weather));
  cloud*=.40+.60*smoothstep(.20,.64,noise(p*.83+6.));
  vec3 color=rock*(.124+.94*diffuse)*mix(vec3(.70,.82,1.),vec3(1.,1.01,1.03),day);
  color+=cloud*vec3(.43,.51,.63)*(.05+.78*day);

  // A few connected mineral seams survive the terminator; the majority of the
  // surface remains matte. The low-frequency mask gates both scales of emission.
  float way=abs(relief-.511-.040*noise(p*1.5-2.));
  float provinces=smoothstep(.40,.62,noise(p*1.04+11.5));
  float lat=abs(local.y+.32*local.x-.23*local.z+.08*noise(p));
  float rift=(1.-smoothstep(.10,.39,lat))*(.17+.83*provinces);
  float mineral=(1.-smoothstep(.007,.034,way))*rift*(.29+.71*coast);
  float warm=mineral*(.34+.66*smoothstep(.37,.76,grain));
  color+=vec3(.99,.49,.20)*warm*(.76-.22*day);
  color+=vec3(.17,.10,.07)*rift*(1.-smoothstep(.027,.085,way))*coast;
  color+=vec3(.16,.20,.40)*provinces*ridge*(.03+.16*coast);
  float litEdge=smoothstep(-.23,.53,incidence);
  color+=rim*litEdge*mix(vec3(.22,.33,.55),vec3(.51,.66,.85),day)*.81;
  color+=rim*(1.-smoothstep(.03,.27,abs(incidence)))*vec3(.15,.072,.044);
  if(worldStyle>.5 && worldStyle<1.5){
    float shelf=smoothstep(.425,.515,basin+.09*relief-worldTraits.y);
    vec3 ocean=mix(vec3(.015,.071,.19),vec3(.044,.27,.31),coast);
    vec3 land=mix(vec3(.16,.28,.23),vec3(.56,.54,.31),smoothstep(.44,.69,relief));
    float waterSheen=pow(max(dot(n,normalize(key+view)),0.),44.)*(1.-shelf);
    color=mix(ocean,land,shelf)*(.25+.87*diffuse)+cloud*vec3(.46,.55,.62)*day*.88;
    color+=vec3(.62,.86,1.)*waterSheen*day+rim*litEdge*vec3(.12,.29,.39);
  } else if(worldStyle>1.5 && worldStyle<2.5){
    float band=local.y*worldTraits.z+warp.x*2.1+1.2*sin(local.x*3.1+local.z*2.3);
    float strata=.35+.34*sin(band)+.13*sin(band*2.7+basin*4.);
    vec3 gas=mix(vec3(.23,.16,.25),vec3(.78,.51,.28),smoothstep(.11,.80,strata));
    float eyeStorm=exp(-11.*abs(local.y+.28)-8.*abs(local.z-.40))*smoothstep(-.2,.4,local.x);
    gas+=vec3(.32,.14,.07)*eyeStorm*(.38+.62*sin(relief*14.)*sin(relief*14.));
    color=gas*(.26+.77*diffuse)+rim*litEdge*vec3(.47,.28,.22)+grain*.03*day;
  } else if(worldStyle>2.5){
    float polar=smoothstep(.43,.87,abs(local.y+warp.z*.19)+worldTraits.y);
    float fault=1.-smoothstep(.009,.022,abs(relief-.49));
    float shelves=smoothstep(.34,.57,basin-.12*warp.y);
    vec3 ice=mix(vec3(.064,.24,.30),vec3(.42,.72,.70),shelves);
    ice=mix(ice,vec3(.77,.88,.85),polar*.86);
    color=ice*(.22+.79*diffuse)*(1.-fault*.47)+rim*litEdge*vec3(.15,.43,.43);
    color+=fault*shelves*vec3(.025,.085,.10)*(1.-day);
  }
  float field=clamp(.50+local.x*.37-local.y*.21+(basin-.45)*.58,.08,.94);
  float exposed=1.-smoothstep(coverage-.055,coverage+.006,field);
  if(exposed<.015) discard;
  float forming=step(.01,coverage)*(1.-step(.98,coverage));
  float front=forming*exp(-abs(coverage-field)*47.);
  gl_FragColor=vec4(color*tint+front*vec3(.27,.45,1.)*.55,opacity*exposed);
}
`;

export const airFragment = `
varying vec3 normalView, eye;
uniform float opacity;
uniform float worldStyle;
uniform vec3 worldTint;
void main() {
  vec3 n=normalize(normalView);
  float light=dot(n,${keyLight});
  float air=dot(n,normalize(eye));
  float path=smoothstep(.0,.265,air)*(1.-smoothstep(.265,.40,air));
  float exposure=.015+.89*pow(smoothstep(-.32,.71,light),1.65);
  vec3 tint=mix(vec3(.21,.31,.48),vec3(.48,.63,.82),path);
  if(worldStyle>1.5 && worldStyle<2.5) tint=mix(vec3(.41,.24,.18),vec3(.88,.61,.42),path);
  if(worldStyle>2.5) tint=mix(vec3(.14,.31,.34),vec3(.42,.83,.76),path);
  gl_FragColor=vec4(tint*worldTint, path*path*exposure*(worldStyle>2.5?1.0:.70)*opacity);
}
`;

// Shared angular field for the continuous dust lanes and their advected points.
const spiral = `
const float TAU=6.2831853;
float lane(float r,float arm,float drift) {
  return (TAU/4.)*arm + .20*sin(arm*6.4) + 3.65*log(.19+r) + drift*.104;
}
vec3 incline(vec3 p) {
  return vec3(p.x*.94-p.y*.345, p.x*.255+p.y*.711-p.z*.635, p.x*.224+p.y*.595+p.z*.773);
}
`;

export const evolutionVertex = `
attribute vec3 seeds;
uniform float time, ratio, opacity, flow, shell, beam;
varying vec4 light;
varying float pearl;
${spiral}
void main(){
  float a=seeds.x, b=seeds.y, c=seeds.z;
  float phase=fract(b-time*.024);
  float radius=.065+1.19*pow(phase,1.31);
  float arm=floor(a*4.);
  float angle=lane(radius,arm,time*.62)+(fract(a*4.)-.5)*(.15+.43*radius);
  vec3 swirl=incline(vec3(cos(angle)*radius,sin(angle)*radius,(c-.5)*(.13+.23*radius)));
  float height=b*2.-1.;
  float longitude=a*TAU+time*.11;
  float latitude=sqrt(max(0.,1.-height*height));
  vec3 sphere=vec3(latitude*cos(longitude),height,latitude*sin(longitude))*(.83+.086*c);
  vec3 unrest=.075*sin(vec3(time*.73+b*31.,time*.52+a*43.,time*.67+c*28.));
  float winding=smoothstep(.15,.68,flow);
  float shellMix=shell*smoothstep(.78,1.,flow);
  vec3 p=mix(mix(position*1.15+unrest,swirl,winding),sphere,shellMix);
  float laneSide=step(.51,c)*2.-1.;
  float distance=.1+1.52*phase;
  vec3 stream=vec3(laneSide*distance,laneSide*(distance*.38-.09)+(a-.5)*(.09+.28*phase), (c-.5)*.60+(b-.5)*.13);
  p=mix(p,stream,beam*(1.-shell));
  vec4 view=modelViewMatrix*vec4(p,1.);
  gl_Position=projectionMatrix*view;
  pearl=smoothstep(.95,1.,c)*(.72+.28*cos(time+a*40.));
  gl_PointSize=ratio*clamp((.045+.044*c+.027*pearl)*225./max(1.,-view.z),.78,6.3);
  vec3 ignition=mix(vec3(1.18,.35,.13),vec3(.66,.30,1.1),smoothstep(.25,.76,b));
  vec3 ion=mix(vec3(.27,.49,1.19),vec3(.76,.42,1.15),smoothstep(.18,.85,c));
  ion=mix(ion,vec3(.66,.84,1.40),beam*.61);
  light=vec4(mix(mix(ignition,ion,flow),vec3(1.09,1.07,1.26),pearl*.68),
    opacity*(.33+.68*c+.33*pearl)*(1.-.52*smoothstep(.93,1.,phase)*(1.-shell)));
}
`;

export const vortexVertex = `
attribute vec3 seeds;
uniform float time, ratio, opacity;
varying vec4 light;
varying float pearl;
${spiral}
void main(){
  float a=seeds.x, b=seeds.y, c=seeds.z;
  float arm=min(floor(a*4.),3.);
  float spread=fract(a*4.);
  bool outer=c>.91;
  float phase=fract(b+time*(outer?.046:-(.072+.048*c)));
  float r=.043+(outer?1.25:1.03)*pow(phase,outer?.63:1.31);
  float width=.14+.41*r;
  // Skew across each lane. Only the longest filaments extend to the perimeter.
  float stream=2.*spread-1.;
  float offset=stream*(.48+abs(stream)*.86)*width;
  offset+=.069*sin(r*15.2+arm*7.)+.024*sin(time*.55+c*28.+r*12.);
  if(outer) offset+=.7*sin(a*43.+r*9.);
  float angle=lane(r,arm,time)+offset;
  float roll=sin(angle*2.+4.6*r)*(.045+.061*r);
  float z=(c-.49)*(.10+.36*r)+roll;
  if(outer) z+=(c-.95)*2.8;
  vec3 point=incline(vec3(cos(angle)*r,sin(angle)*r,z));
  vec4 view=modelViewMatrix*vec4(point,1.);
  gl_Position=projectionMatrix*view;
  float front=smoothstep(-.30,.35,point.z);
  float seam=smoothstep(.009,.09,r-.043)*(1.-smoothstep(outer?.86:.67,outer?1.29:1.08,r));
  float laneDensity=pow(1.-abs(stream),.52);
  float pulse=.70+.30*sin(r*17.+arm*2.1+time*.30);
  float veil=1.-.67*smoothstep(.018,.23,-z)*(1.-smoothstep(.30,.80,r));
  pearl=step(.988,fract(a*71.+c*53.));
  float fine=.77+1.19*c*c+1.13*pearl;
  gl_PointSize=ratio*clamp(fine*18./-view.z*(.73+.48*front),.65,7.);
  vec3 color=mix(vec3(.23,.43,1.13),vec3(.98,.56,1.16),exp(-r*2.65));
  color=mix(color,vec3(1.19,1.07,1.36),pearl*.75);
  float weight=(.41+.61*pulse)*(.12+.77*laneDensity)*(.35+.65*front)*veil;
  light=vec4(color,weight*seam*opacity*(outer?.41:1.)*(1.+.31*pearl));
}
`;

export const vortexPoint = `
varying vec4 light;
varying float pearl;
void main(){
  float r=length(gl_PointCoord-.5)*2.;
  float falloff=(1.-smoothstep(.30,1.,r))*exp(-2.8*r*r);
  float a=falloff*(.73+.27*exp(-r*r*5.))+pearl*exp(-12.*r*r)*.31;
  gl_FragColor=vec4(light.rgb,light.a*a);
}
`;

export const dustVertex = `
uniform float offset;
varying vec2 disk;
${spiral}
void main() {
  disk=position.xy;
  gl_Position=projectionMatrix*modelViewMatrix*vec4(incline(vec3(position.xy,offset)),1.);
}
`;

export const dustFragment = `
uniform float time, opacity, offset;
varying vec2 disk;
${spiral}
${noise}
void main(){
  float r=length(disk);
  float angle=atan(disk.y,disk.x);
  float section=0.;
  float filament=0.;
  for(int i=0;i<4;i++){
    float arm=float(i);
    float base=lane(r,arm,time)+.069*sin(r*15.2+arm*7.)+.05*offset;
    float separation=abs(atan(sin(angle-base),cos(angle-base)));
    float w=(.102+.19*r)*(1.+.31*cos(r*24.+arm*3.));
    float sway=.55+.45*sin(17.*r+arm*2.1+time*.30);
    float laneWeight=(.66+.34*sin(r*4.8+arm*1.8))*mix(.56,1.,sway);
    float branch=atan(sin(angle-base-.14-r*.31),cos(angle-base-.14-r*.31));
    section+=(exp(-separation*separation/(w*w))+exp(-branch*branch/(w*w*.15))*.30)*laneWeight;
    float thread=separation-(.030+.027*sin(r*18.+arm));
    filament+=exp(-thread*thread/(w*w*.17))*laneWeight;
  }
  vec3 turbulence=vec3(disk*18.3,.29*offset+.11*time);
  float grain=.58*noise(turbulence)+.42*noise(turbulence*2.8+4.7);
  float outer=1.-smoothstep(.58,1.10,r);
  float core=(.74*exp(-r*r*187.)+.26*exp(-r*13.))*(1.-smoothstep(.07,.22,r));
  float fading=smoothstep(.023,.127,r)*outer;
  float forward=smoothstep(-.60,.59,disk.y);
  float volume=(.39+.61*forward)*(.31+.69*grain);
  float amount=section*.83*fading*volume;
  float inner=filament*fading*volume*exp(-r*1.36)*1.34;
  vec3 color=mix(vec3(.20,.34,1.12),vec3(.70,.33,1.14),exp(-r*2.7));
  float light=.79+.21*dot(normalize(vec3(disk,.42)),${keyLight});
  // Preserve dark space between the lanes. Colour is concentrated where a
  // bright inner filament overlaps its wider, cooler dust stream.
  float nucleus=core*(offset>.0?.15:1.0);
  float slice=offset>.0?.57:1.;
  float alpha=(amount+inner)*slice+nucleus;
  vec3 radiance=(color*amount+vec3(.79,.60,1.29)*inner)*slice*light
    + vec3(1.30,1.10,1.48)*nucleus;
  gl_FragColor=vec4(radiance/max(.0001,alpha),alpha*opacity);
}
`;
