W=16  # street width
def L(ch,x,y):
    st=f'fill="none" stroke="#000" stroke-width="{W}" stroke-linejoin="miter"'
    t=f'transform="translate({x} {y})"'
    if ch=='I': return f'<path {t} d="M8 0V96" {st}/>'
    if ch=='N': return f'<path {t} fill="#000" d="M0 96V0H16L48 55.43V0H64V96H48V87.43L16 32V96Z"/>'
    if ch=='S': return f'<path {t} d="M64 8H24A16 16 0 0 0 8 24V32A16 16 0 0 0 24 48H40A16 16 0 0 1 56 64V72A16 16 0 0 1 40 88H0" {st}/>'
    if ch=='T': return f'<path {t} d="M0 8H64M32 8V96" {st}/>'
    if ch=='U': return f'<path {t} d="M8 0V72A16 16 0 0 0 24 88H40A16 16 0 0 0 56 72V0" {st}/>'
w={'I':16,'N':64,'S':64,'T':64,'U':64}
def row(s,x0,y,g=24):
    out=[];x=x0
    for c in s: out.append(L(c,x,y)); x+=w[c]+g
    return ''.join(out), x-g
m=24;g=24
body,xe=row("INSITU",m,m,g)
open('d-wordmark.svg','w').write(f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {xe+m} {96+2*m}">{body}</svg>')
r1,e1=row("INS",m,m,g); r2,e2=row("ITU",m,m+96+g,g)
W2=e1+m; H2=96*2+g+2*m
open('d-block.svg','w').write(f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {W2} {H2}">{r1}{r2}</svg>')
print(W2,H2,xe+m)
