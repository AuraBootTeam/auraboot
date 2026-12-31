package com.auraboot.framework.rag.service;

import org.apache.pdfbox.contentstream.PDFGraphicsStreamEngine;
import org.apache.pdfbox.cos.COSName;
import org.apache.pdfbox.pdmodel.PDPage;
import org.apache.pdfbox.pdmodel.graphics.image.PDImage;
import java.awt.geom.Point2D;
import java.io.IOException;
import java.util.*;

/** Native PDF table ruling coordinates, in the same top-left space as horizontal text. */
final class PdfRulings extends PDFGraphicsStreamEngine {
    record Edge(float x,float top,float bottom) {}
    record Divider(float y,float left,float right) {}
    record Grid(List<Edge> vertical,List<Divider> horizontal) {}
    private static final Grid EMPTY=new Grid(List.of(),List.of());
    private final List<Divider> horizontal=new ArrayList<>(),bars=new ArrayList<>();
    private final List<Edge> painted=new ArrayList<>(),pending=new ArrayList<>();
    private Point2D start,current;
    private final float left,top;

    PdfRulings(PDPage page) {
        super(page);
        left=page.getCropBox().getLowerLeftX();
        top=page.getCropBox().getUpperRightY();
    }

    static Grid read(PDPage page) {
        if (page.getRotation()!=0) return EMPTY;
        var reader=new PdfRulings(page);
        try {
            reader.processPage(page);
            return new Grid(reader.painted,reader.horizontal);
        } catch (IOException | RuntimeException ignored) {
            return EMPTY;
        }
    }

    private void edge(Point2D a,Point2D b) {
        if (a==null || b==null || pending.size()+painted.size()>=16000) return;
        float x=(float)a.getX()-left, y=top-(float)a.getY(), z=top-(float)b.getY();
        if (Math.abs(a.getX()-b.getX())<0.4 && Math.abs(y-z)>=4)
            pending.add(new Edge(x,Math.min(y,z),Math.max(y,z)));
        float x2=(float)b.getX()-left;
        if (Math.abs(y-z)<0.4 && Math.abs(x-x2)>=4 && horizontal.size()+bars.size()<16000)
            bars.add(new Divider(y,Math.min(x,x2),Math.max(x,x2)));
    }
    @Override public void appendRectangle(Point2D a,Point2D b,Point2D c,Point2D d) {
        edge(a,b);edge(b,c);edge(c,d);edge(d,a);
        current=start=a;
    }
    @Override public void moveTo(float x,float y) { current=start=new Point2D.Float(x,y); }
    @Override public void lineTo(float x,float y) {
        var next=new Point2D.Float(x,y);
        edge(current,next);
        current=next;
    }
    @Override public void curveTo(float a,float b,float c,float d,float x,float y) { current=new Point2D.Float(x,y); }
    @Override public void closePath() { edge(current,start);current=start; }
    @Override public Point2D getCurrentPoint() { return current; }
    @Override public void endPath() { pending.clear();bars.clear();current=start=null; }
    @Override public void strokePath() { painted.addAll(pending);horizontal.addAll(bars);endPath(); }
    @Override public void fillPath(int rule) { strokePath(); }
    @Override public void fillAndStrokePath(int rule) { strokePath(); }
    @Override public void clip(int rule) {}
    @Override public void drawImage(PDImage image) {}
    @Override public void shadingFill(COSName name) {}
}
