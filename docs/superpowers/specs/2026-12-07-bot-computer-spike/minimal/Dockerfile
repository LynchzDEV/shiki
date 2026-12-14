FROM ubuntu:24.04
ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update && apt-get install -y --no-install-recommends software-properties-common gpg-agent ca-certificates curl \
 && add-apt-repository -y ppa:xtradeb/apps \
 && apt-get update && apt-get install -y --no-install-recommends \
    tigervnc-standalone-server x11-utils xfce4 xfce4-terminal mousepad dbus-x11 at-spi2-core libxi6 \
    chromium xdotool scrot imagemagick socat websockify python3-numpy fonts-dejavu-core \
 && apt-get clean && rm -rf /var/lib/apt/lists/*
RUN curl -fsSL https://github.com/novnc/noVNC/archive/refs/tags/v1.7.0.tar.gz | tar -xz -C /opt \
 && mv /opt/noVNC-1.7.0 /opt/novnc && ln -s vnc.html /opt/novnc/index.html
RUN userdel -r ubuntu && useradd -m -s /bin/bash -u 1000 bot
COPY --chmod=755 start.sh /usr/local/bin/start.sh
USER bot
WORKDIR /home/bot
ENV DISPLAY=:1
EXPOSE 6080
CMD ["/usr/local/bin/start.sh"]
